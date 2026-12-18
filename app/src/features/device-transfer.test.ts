// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeviceTransferPage, type SecureTransferBridge, type DeviceTransferController } from './device-transfer';
const panels: DeviceTransferController[] = [];
afterEach(() => { panels.splice(0).forEach(panel => panel.dispose()); document.body.replaceChildren(); });
function mount() {
  const bridge = {
    workdataDeviceSummary: vi.fn(), pairWorkdataDevice: vi.fn(), revokeWorkdataDevice: vi.fn(), exportWorkdata: vi.fn(),
    previewWorkdata: vi.fn(), confirmWorkdataImport: vi.fn(), commitWorkdataImport: vi.fn(),
    accountOrganization: vi.fn(), updateAccountOrganization: vi.fn(), groups: vi.fn(), saveGroup: vi.fn(),
  } satisfies SecureTransferBridge;
  const host = document.createElement('main'); document.body.append(host);
  const panel = createDeviceTransferPage(host, bridge); panels.push(panel);
  return { panel, host, bridge };
}
describe('迁移页面的真实能力范围', () => {
  it('明确登录迁移未实现且没有 Cookie 导出入口，不自动生成设备密钥', async () => {
    const { panel, host, bridge } = mount(); await panel.show(null);
    expect(host.textContent).toContain('登录资料迁移尚不可用');
    expect(host.textContent).toContain('Cookie-only 草案没有接入本版本');
    expect(host.querySelector('[data-export-form]')).toBeNull();
    expect(host.querySelector('[data-workdata-unlock]')).not.toBeNull();
    expect(bridge.workdataDeviceSummary).not.toHaveBeenCalled();
  });
  it('路由离开清空表单；重新进入必须再次解锁，销毁后不能复活', async () => {
    const { panel, host } = mount(); await panel.show(null);
    const field = host.querySelector<HTMLInputElement>('[name="devicePassphrase"]')!;
    field.value = 'synthetic-unsent-password';
    panel.hide(); expect(host.textContent).toBe('');
    panel.update(null); expect(host.textContent).toBe('');
    await panel.show(null);
    expect(host.querySelector<HTMLInputElement>('[name="devicePassphrase"]')!.value).toBe('');
    panel.dispose(); await panel.show(null); expect(host.textContent).toBe('');
  });
});
