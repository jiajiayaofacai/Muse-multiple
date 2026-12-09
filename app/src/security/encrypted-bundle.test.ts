// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openTransfer, sealTransfer, type TransferBinding } from './encrypted-bundle';

// Only synthetic workdata and empty session records; never read browser profiles.
const NOW = 1_800_000_000_000;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 16 * 1024 * 1024;
const SOURCE = '11111111-1111-4111-8111-111111111111';
const TARGET = '22222222-2222-4222-a222-222222222222';
const TRANSFER = '33333333-3333-4333-b333-333333333333';
const OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PASSPHRASE = '仅供合成测试的中文迁移口令';
const OPEN_ERROR = '无法打开迁移包：口令错误或内容无效。';
const SEAL_ERROR = '无法创建迁移包：请检查口令、绑定信息和数据大小。';
const binding: TransferBinding = {
  sourceDeviceId: SOURCE, targetDeviceId: TARGET, transferId: TRANSFER, expiresAt: NOW + 3_600_000,
};
const payload = {
  kind: 'workdata', title: '合成迁移样本', entries: [{ label: '测试条目', count: 2 }], enabled: true, optional: null,
};
type TestEnvelope = {
  version: number;
  purpose: string;
  binding: TransferBinding;
  salt: string;
  nonce: string;
  ciphertext: string;
};
let sealed: string;
const envelope = (): TestEnvelope => JSON.parse(sealed) as TestEnvelope;
const tamperBytes = (base64: string, last = false) => {
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  bytes[last ? bytes.length - 1 : 0] ^= 1;
  return btoa(String.fromCharCode(...bytes));
};

beforeAll(async () => { sealed = await sealTransfer(payload, PASSPHRASE, binding, NOW); }, 30_000);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('本机加密迁移信封', () => {
  it('中文口令与 JSON 往返，信封不携带明文数据或口令', async () => {
    expect(await openTransfer(sealed, PASSPHRASE, TARGET, NOW)).toEqual({ binding, payload });
    expect(sealed).not.toContain(payload.title);
    expect(sealed).not.toContain(PASSPHRASE);
    const value = envelope();
    expect(Object.keys(value).sort()).toEqual(['binding', 'ciphertext', 'nonce', 'purpose', 'salt', 'version']);
    expect(value.version).toBe(1);
    expect(value.purpose).toBe('muse-multiple-transfer');
    expect(atob(value.salt)).toHaveLength(16);
    expect(atob(value.nonce)).toHaveLength(12);
    expect(atob(value.ciphertext).length).toBe(new TextEncoder().encode(JSON.stringify(payload)).length + 16);
    expect(new TextEncoder().encode(sealed).length).toBeLessThanOrEqual(MAX_BYTES);
  });

  it.each([null, false, 7, ['合成条目'], { kind: 'session', records: [] }])('支持 JSON 值 %#，不解释或读取会话数据', async value => {
    const text = await sealTransfer(value, PASSPHRASE, binding, NOW);
    expect((await openTransfer(text, PASSPHRASE, TARGET, NOW)).payload).toEqual(value);
  }, 30_000);

  it('每次封装使用新的随机盐与 nonce', async () => {
    const next = JSON.parse(await sealTransfer(payload, PASSPHRASE, binding, NOW)) as TestEnvelope;
    expect(next.salt).not.toBe(envelope().salt);
    expect(next.nonce).not.toBe(envelope().nonce);
    expect(next.ciphertext).not.toBe(envelope().ciphertext);
  });

  it('实际使用固定 PBKDF2/SHA256/600000、不可导出的 AES-256-GCM 密钥和认证头', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    const encrypt = vi.spyOn(crypto.subtle, 'encrypt');
    const text = await sealTransfer(payload, PASSPHRASE, binding, NOW);
    const value = JSON.parse(text) as TestEnvelope;
    expect(derive).toHaveBeenCalledOnce();
    expect(derive.mock.calls[0][0]).toMatchObject({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000 });
    expect(derive.mock.calls[0][2]).toEqual({ name: 'AES-GCM', length: 256 });
    expect(derive.mock.calls[0][3]).toBe(false);
    expect(derive.mock.calls[0][4]).toEqual(['encrypt']);
    const key = await derive.mock.results[0].value as CryptoKey;
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    const parameters = encrypt.mock.calls[0][0] as AesGcmParams;
    expect(parameters.name).toBe('AES-GCM');
    expect(parameters.tagLength).toBe(128);
    expect(new Uint8Array(parameters.iv as ArrayBuffer)).toHaveLength(12);
    expect(JSON.parse(new TextDecoder().decode(parameters.additionalData))).toEqual({
      version: 1, purpose: 'muse-multiple-transfer', binding, salt: value.salt, nonce: value.nonce,
    });
  });

  it('错误口令、密文及认证标签损坏只返回相同的 UI 安全错误', async () => {
    await expect(openTransfer(sealed, 'different-synthetic-passphrase', TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    for (const last of [false, true]) {
      const value = envelope();
      value.ciphertext = tamperBytes(value.ciphertext, last);
      await expect(openTransfer(JSON.stringify(value), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    }
  }, 30_000);

  it.each(['sourceDeviceId', 'targetDeviceId', 'transferId', 'expiresAt'] as const)('认证绑定字段 %s；不能改收件人后解密', async field => {
    const value = envelope();
    if (field === 'expiresAt') value.binding.expiresAt += 1000;
    else value.binding[field] = OTHER;
    await expect(openTransfer(JSON.stringify(value), PASSPHRASE, value.binding.targetDeviceId, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
  });

  it.each(['salt', 'nonce'] as const)('修改 %s 不能打开', async field => {
    const value = envelope();
    value[field] = tamperBytes(value[field]);
    await expect(openTransfer(JSON.stringify(value), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
  });

  it('不受 JSON 属性顺序和排版影响，认证使用固定顺序的头', async () => {
    const value = envelope();
    const reordered = {
      ciphertext: value.ciphertext, nonce: value.nonce, salt: value.salt,
      binding: { expiresAt: binding.expiresAt, transferId: TRANSFER, targetDeviceId: TARGET, sourceDeviceId: SOURCE },
      purpose: value.purpose, version: value.version,
    };
    expect(await openTransfer(JSON.stringify(reordered, null, 2), PASSPHRASE, TARGET, NOW)).toEqual({ binding, payload });
  });

  it('拒绝不匹配或非规范的目标设备，且不进行密钥派生', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    for (const target of [OTHER, TARGET.toUpperCase(), '', 'not-a-device']) {
      await expect(openTransfer(sealed, PASSPHRASE, target, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    }
    expect(derive).not.toHaveBeenCalled();
  });

  it('到期即拒绝；打开时也拒绝超过未来七天的期限', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    await expect(openTransfer(sealed, PASSPHRASE, TARGET, binding.expiresAt)).rejects.toEqual(new Error(OPEN_ERROR));
    await expect(openTransfer(sealed, PASSPHRASE, TARGET, binding.expiresAt + 1)).rejects.toEqual(new Error(OPEN_ERROR));
    await expect(openTransfer(sealed, PASSPHRASE, TARGET, binding.expiresAt - WEEK - 1)).rejects.toEqual(new Error(OPEN_ERROR));
    expect(derive).not.toHaveBeenCalled();
  });

  it('允许正好七天以及到期前一毫秒，默认时钟使用 Date.now', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const nextBinding = { ...binding, expiresAt: NOW + WEEK };
    const text = await sealTransfer(payload, PASSPHRASE, nextBinding);
    expect((await openTransfer(text, PASSPHRASE, TARGET)).binding).toEqual(nextBinding);
    expect((await openTransfer(text, PASSPHRASE, TARGET, nextBinding.expiresAt - 1)).payload).toEqual(payload);
  }, 30_000);

  it.each([NOW, NOW - 1, NOW + WEEK + 1, NOW + 0.5, NaN, Infinity])('拒绝封装非法到期时间 %#', async expiresAt => {
    await expect(sealTransfer(payload, PASSPHRASE, { ...binding, expiresAt }, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
  });

  it.each([-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])('拒绝非法当前时间 %#', async now => {
    await expect(sealTransfer(payload, PASSPHRASE, binding, now)).rejects.toEqual(new Error(SEAL_ERROR));
    await expect(openTransfer(sealed, PASSPHRASE, TARGET, now)).rejects.toEqual(new Error(OPEN_ERROR));
  });

  it.each(['sourceDeviceId', 'targetDeviceId', 'transferId'] as const)('封装和打开都严格验证 UUID v4 字段 %s', async field => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    for (const id of [OTHER.toUpperCase(), SOURCE.replace('-4111-', '-1111-'), SOURCE.replace('-8111-', '-7111-'), `${SOURCE} `, '']) {
      const nextBinding = { ...binding, [field]: id };
      await expect(sealTransfer(payload, PASSPHRASE, nextBinding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
      await expect(openTransfer(JSON.stringify({ ...envelope(), binding: nextBinding }), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    }
    expect(derive).not.toHaveBeenCalled();
  });

  it('拒绝未知、缺失字段、版本、用途和算法参数', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    const value = envelope();
    const invalid: unknown[] = [
      { ...value, version: 2 }, { ...value, version: '1' }, { ...value, purpose: 'other-purpose' },
      { ...value, iterations: 1 }, { ...value, algorithm: 'AES-CBC' }, { ...value, payload },
      { ...value, binding: { ...binding, extra: true } }, { ...value, binding: null }, { ...value, binding: [] },
      { ...value, binding: { ...binding, expiresAt: String(binding.expiresAt) } },
    ];
    for (const field of Object.keys(value)) {
      const missing = { ...value } as Record<string, unknown>;
      delete missing[field];
      invalid.push(missing);
    }
    for (const item of invalid) {
      await expect(openTransfer(JSON.stringify(item), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    }
    await expect(sealTransfer(payload, PASSPHRASE, { ...binding, extra: true } as TransferBinding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    expect(derive).not.toHaveBeenCalled();
  });

  it('严格拒绝 Base64 空白、URL 字母表、缺失/多余填充、非零填充位及错误字节长度', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    const value = envelope();
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const padIndex = alphabet.indexOf(value.salt.at(-3)!);
    const invalid = [
      { ...value, salt: `${value.salt}\n` }, { ...value, salt: `-${value.salt.slice(1)}` },
      { ...value, salt: `_${value.salt.slice(1)}` }, { ...value, salt: value.salt.slice(0, -2) },
      { ...value, salt: `${value.salt.slice(0, -3)}${alphabet[padIndex + 1]}==` },
      { ...value, salt: btoa('x'.repeat(15)) }, { ...value, salt: btoa('x'.repeat(17)) },
      { ...value, nonce: `${value.nonce}====` }, { ...value, nonce: btoa('x'.repeat(11)) },
      { ...value, nonce: btoa('x'.repeat(13)) }, { ...value, ciphertext: '' },
      { ...value, ciphertext: btoa('x'.repeat(16)) }, { ...value, ciphertext: `!${value.ciphertext.slice(1)}` },
      { ...value, salt: 42 },
    ];
    for (const item of invalid) {
      await expect(openTransfer(JSON.stringify(item), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    }
    expect(derive).not.toHaveBeenCalled();
  });

  it.each(['', '{', 'null', '[]', '1', '"text"'])('拒绝畸形 JSON/非信封输入 %#', async text => {
    await expect(openTransfer(text, PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
  });

  it('在 JSON 解析和密钥派生之前按 UTF-8 字节拒绝超过 16 MiB 的信封', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    await expect(openTransfer(' '.repeat(MAX_BYTES + 1), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    await expect(openTransfer(JSON.stringify('中'.repeat(Math.ceil(MAX_BYTES / 3))), PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    expect(parse).not.toHaveBeenCalled();
    expect(derive).not.toHaveBeenCalled();
  });

  it('封装限制 UTF-8 数据大小并预留 Base64、标签和信封头的空间', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    await expect(sealTransfer('x'.repeat(MAX_BYTES), PASSPHRASE, binding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    await expect(sealTransfer('中'.repeat(Math.ceil(MAX_BYTES / 3)), PASSPHRASE, binding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    await expect(sealTransfer('x'.repeat(12 * 1024 * 1024), PASSPHRASE, binding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    expect(derive).not.toHaveBeenCalled();
  }, 30_000);

  it.each(['x'.repeat(11), 'x'.repeat(257), '中'.repeat(11), '😀'.repeat(11), `valid-length-\ud800`])('拒绝不满足 12..256 个 Unicode 字符或非法 Unicode 的口令 %#', async passphrase => {
    await expect(sealTransfer(payload, passphrase, binding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    await expect(openTransfer(sealed, passphrase, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
  });

  it.each(['中'.repeat(12), '😀'.repeat(256), '  synthetic phrase  '])('允许口令边界与空白，不裁剪口令 %#', async passphrase => {
    const text = await sealTransfer(payload, passphrase, binding, NOW);
    expect((await openTransfer(text, passphrase, TARGET, NOW)).payload).toEqual(payload);
    if (passphrase.trim() !== passphrase) {
      await expect(openTransfer(text, passphrase.trim(), TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
    }
  }, 30_000);

  it('拒绝不能表示为 JSON 的载荷，不外泄序列化异常内容', async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const invalid = [undefined, 1n, () => 'synthetic', Symbol('synthetic'), NaN, { value: undefined }, cyclic,
      { toJSON() { throw new Error('synthetic-private-error'); } }];
    for (const value of invalid) {
      await expect(sealTransfer(value, PASSPHRASE, binding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    }
  });

  it('异步派生期间调用方改动绑定对象不会改变被认证的快照', async () => {
    const mutable = { ...binding };
    const pending = sealTransfer(payload, PASSPHRASE, mutable, NOW);
    mutable.targetDeviceId = OTHER;
    mutable.expiresAt = NOW;
    expect(await openTransfer(await pending, PASSPHRASE, TARGET, NOW)).toEqual({ binding, payload });
  }, 30_000);

  it('Web Crypto 不可用时安全失败，不降级到明文或弱随机数', async () => {
    vi.stubGlobal('crypto', undefined);
    await expect(sealTransfer(payload, PASSPHRASE, binding, NOW)).rejects.toEqual(new Error(SEAL_ERROR));
    await expect(openTransfer(sealed, PASSPHRASE, TARGET, NOW)).rejects.toEqual(new Error(OPEN_ERROR));
  });
});
