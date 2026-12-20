import React, { useState } from "react";
import { createPortal } from "react-dom";
import { Activity, Clock3, FileText, MapPin, Power } from "lucide-react";
import { AudioControls } from "./audio";
import { localizeBackendMessage } from "./backend-message.mjs";
import { isRemoteClient } from "./client-context.mjs";
import { EnvironmentClock } from "./environment-clock";
import { EnvironmentShield } from "./environment-shield";
import { useTranslation } from "./interface-language.mjs";
import { Modal } from "./modal";
import { NetworkLatency } from "./network-latency";
import { NetworkSpeed } from "./network-speed";
import { exitStatusLabel, networkLabel } from "./safety-state.mjs";

export function EnvironmentMenu({ status, settings, network, proxy, audio, runtimeLabel, busy,
  connected, visible, stopping, onSafety, onSettings, onDetails, onStop }) {
  const tr = useTranslation();
  const [anchor, setAnchor] = useState(null);
  const healthy = status.ready && network.healthy;
  const label = healthy ? tr("环境运行正常") : runtimeLabel;
  const enabled = status.vm_running && !busy && connected;
  const close = () => setAnchor(null);
  const run = action => {
    close();
    action();
  };
  const wait = exitStatusLabel(status);
  const location = status.location;
  const address = [status.safety?.exit_ip || location?.ip, location?.country, location?.city].filter(Boolean).join(" · ");
  const exitLabel = wait ? localizeBackendMessage(wait, tr) : status.network_error ? tr("出口待确认") : address;

  return <>
    <button type="button" className="icon-button environment-trigger" aria-haspopup="dialog"
      aria-expanded={Boolean(anchor)} aria-label={tr("运行环境")} title={tr("运行环境") + " · " + label}
      onClick={event => setAnchor(event.currentTarget)}>
      <Activity size={16} />
      <i className={"status-dot " + (network.dnsUnavailable ? "warning" : network.mode)} />
    </button>
    {anchor && createPortal(
      <Modal title="运行环境" anchor={anchor} onClose={close}>
        <div className="environment-panel" data-environment-dialog="true">
          <button className="environment-row" onClick={() => run(onSafety)} title={tr("网络与隔离检查")}>
            <EnvironmentShield size={16} healthy={healthy} />
            <strong>{label}</strong><small>{networkLabel(network, tr)}</small>
          </button>
          <button className="environment-row" onClick={() => run(() => onSettings("network"))}>
            <MapPin size={15} />
            <span className={address && !wait && !status.network_error ? "status-network-value" : undefined}>
              {exitLabel || tr("指定代理出口")}
            </span>
          </button>
          <div className="environment-metrics">
            <NetworkLatency enabled={enabled} revision={proxy?.revision} selected={proxy?.selected} />
            <NetworkSpeed key={proxy?.selected + ":" + proxy?.revision} enabled={enabled && visible} />
          </div>
          <button className="environment-row" onClick={() => run(() => onSettings("region"))}>
            <Clock3 size={15} />
            <span>{settings.timezone}{settings.auto_timezone && " " + tr("· 自动")}</span>
            <EnvironmentClock timezone={settings.timezone} clock12Hour={settings.clock_12_hour} />
          </button>
          <AudioControls audio={audio} />
          {status.job?.log && <button className="environment-row" onClick={() => run(onDetails)}>
            <FileText size={15} />{tr("操作详情")}
          </button>}
          <div className="environment-actions">
            {status.ready && isRemoteClient() && <small>{tr("文件保存在云端")}</small>}
            {(status.vm_running || busy) && <button disabled={stopping} onClick={() => run(onStop)} title={tr("停止当前环境")}>
              <Power size={14} />{tr("停止环境")}
            </button>}
          </div>
        </div>
      </Modal>, document.body)}
  </>;
}
