import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { codeFromScan } from "../room";
import { Icon } from "./Icon";

interface Detector {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
}
interface DetectorClass {
  new (opts: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
}

/** Reads a frame and returns the text of a QR code in it, if any. */
type Reader = (video: HTMLVideoElement) => Promise<string | null>;

async function makeReader(): Promise<Reader> {
  // Chrome on Android and desktop have a native detector; Safari and Firefox use jsQR.
  const Native = (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Native) {
    try {
      const formats = (await Native.getSupportedFormats?.()) ?? ["qr_code"];
      if (formats.includes("qr_code")) {
        const d = new Native({ formats: ["qr_code"] });
        return async (v) => (await d.detect(v))[0]?.rawValue ?? null;
      }
    } catch {
      /* fall back to jsQR */
    }
  }
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  return async (v) => {
    const w = v.videoWidth;
    const h = v.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, 720 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

/** Full screen camera view that looks for a room's QR code and hands back its 6 digit code. */
export function QrScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const done = useRef(onCode);
  done.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(window.isSecureContext ? t("scan.unsupported") : t("scan.needsHttps"));
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      } catch (e) {
        setError((e as DOMException).name === "NotAllowedError" ? t("scan.denied") : t("scan.noCamera"));
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const v = video.current!;
      v.srcObject = stream;
      await v.play().catch(() => {});
      const read = await makeReader();
      const tick = async () => {
        if (stopped) return;
        try {
          const text = await read(v);
          if (text) {
            const code = codeFromScan(text);
            if (code) {
              navigator.vibrate?.(40);
              done.current(code);
              return;
            }
            setHint(t("scan.notEncore"));
          }
        } catch {
          /* next frame */
        }
        timer = window.setTimeout(tick, 180);
      };
      void tick();
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="scanner" role="dialog" aria-label={t("scan.title")}>
      <video ref={video} playsInline muted />
      <div className="scanner-frame" aria-hidden="true" />
      <div className="scanner-top">
        <span>{t("scan.title")}</span>
        <button className="icon-btn" onClick={onClose} aria-label={t("common.close")}><Icon name="x" /></button>
      </div>
      <div className="scanner-bottom">
        {error ? <div className="alert">{error}</div> : <p>{hint || t("scan.point")}</p>}
        <button className="btn big" onClick={onClose}>{t("scan.typeInstead")}</button>
      </div>
    </div>
  );
}
