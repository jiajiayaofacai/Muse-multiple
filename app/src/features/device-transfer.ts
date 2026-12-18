import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { createWorkdataTransferPanel, type WorkdataTransferBridge } from './workdata-transfer-panel';
import { escapeHtml as esc } from '../ui/markup';
import './device-transfer.css';

export type SecureTransferBridge = WorkdataTransferBridge;
export interface DeviceTransferController {
  element: HTMLElement;
  show(snapshot: WorkspaceSnapshot | null): Promise<void>;
  update(snapshot: WorkspaceSnapshot | null): void;
  hide(): void;
  dispose(): void;
}
function confirmDialog(title: string, message: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  const dialog = document.createElement('dialog');
  const heading = `workdata-confirm-${crypto.randomUUID()}`;
  dialog.className = 'device-transfer-confirm';
  dialog.setAttribute('aria-labelledby', heading);
  dialog.innerHTML = `<h1 id="${heading}">${esc(title)}</h1><p>${esc(message)}</p><form method="dialog"><button value="cancel" autofocus>取消</button><button value="confirm" class="primary">确认</button></form>`;
  return new Promise(resolve => {
    const cancel = () => dialog.close('cancel');
    dialog.addEventListener('close', () => {
      const accepted = !signal?.aborted && dialog.returnValue === 'confirm';
      dialog.returnValue = '';
      signal?.removeEventListener('abort', cancel);
      dialog.remove();
      resolve(accepted);
    }, { once: true });
    signal?.addEventListener('abort', cancel, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function createDeviceTransferPage(
  host: HTMLElement,
  bridge: SecureTransferBridge,
  confirm: (title: string, message: string, signal?: AbortSignal) => Promise<boolean> = confirmDialog,
): DeviceTransferController {
  const element = document.createElement('section');
  element.className = 'page device-transfer-page';
  const panel = createWorkdataTransferPanel(bridge, confirm);
  let visible = false;
  let disposed = false;
  function render(snapshot: WorkspaceSnapshot | null): void {
    element.innerHTML = `<header class="page-heading"><div><span class="eyebrow">LOCAL DEVICE TRANSFER</span><h1>设备配对与工作数据迁移</h1><p>只迁移你明确选择的本机工作数据，不创建远端同步服务器。</p></div></header>
      <aside class="transfer-warning"><h2>登录资料迁移尚不可用</h2><p>完整 WebView2 Profile、Cookie、localStorage、IndexedDB 与认证来源域迁移尚未实现或验收。原 Cookie-only 草案没有接入本版本，不能据此承诺目标设备免登录。新设备仍需由你在各账号原页完成登录及验证码／两步验证。</p></aside>`;
    panel.update(snapshot);
    element.append(panel.element);
  }
  return {
    element,
    async show(snapshot): Promise<void> {
      if (disposed) return;
      visible = true;
      host.replaceChildren(element);
      render(snapshot);
    },
    update(snapshot): void { if (!disposed && visible) panel.update(snapshot); },
    hide(): void {
      if (!visible) return;
      visible = false;
      panel.hide();
      element.replaceChildren();
    },
    dispose(): void {
      disposed = true; visible = false;
      panel.dispose(); element.replaceChildren();
    },
  };
}
