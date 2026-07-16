export function SpatialTheme() {
  return (
    <>
      <div className="spatial-backdrop" aria-hidden="true" />

      <style jsx global>{`
        [data-spatial-shell] {
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", Inter, ui-sans-serif, system-ui, sans-serif;
          --forge-ease: cubic-bezier(0.22, 1, 0.36, 1);
        }

        .spatial-backdrop {
          position: fixed;
          inset: 0;
          z-index: 0;
          overflow: hidden;
          pointer-events: none;
          background:
            radial-gradient(ellipse 42rem 32rem at 58% -10%, rgba(92, 111, 242, 0.19), transparent 72%),
            radial-gradient(ellipse 34rem 42rem at 101% 38%, rgba(38, 153, 200, 0.075), transparent 74%),
            radial-gradient(ellipse 28rem 24rem at 28% 98%, rgba(105, 68, 184, 0.045), transparent 76%),
            linear-gradient(145deg, #0b0d12 0%, #07090d 58%, #090c11 100%);
        }

        .spatial-backdrop::before {
          position: absolute;
          left: 25%;
          top: -28%;
          width: 62%;
          height: 145%;
          border-radius: 50%;
          background: linear-gradient(
            104deg,
            transparent 23%,
            rgba(116, 136, 255, 0.035) 43%,
            rgba(129, 218, 255, 0.075) 50%,
            rgba(104, 116, 235, 0.028) 57%,
            transparent 76%
          );
          filter: blur(54px);
          transform: rotate(12deg);
          content: "";
        }

        .spatial-backdrop::after {
          position: absolute;
          inset: 0;
          background:
            linear-gradient(115deg, transparent 0 48.5%, rgba(167, 186, 255, 0.018) 50%, transparent 51.5%),
            linear-gradient(180deg, rgba(255, 255, 255, 0.012), transparent 24%);
          background-size: 22rem 22rem, auto;
          content: "";
          opacity: 0.7;
        }

        .light .spatial-backdrop {
          background:
            radial-gradient(ellipse 42rem 30rem at 59% -8%, rgba(91, 111, 224, 0.13), transparent 72%),
            radial-gradient(ellipse 36rem 40rem at 102% 34%, rgba(63, 166, 198, 0.075), transparent 75%),
            radial-gradient(ellipse 26rem 24rem at 25% 100%, rgba(117, 89, 188, 0.045), transparent 76%),
            linear-gradient(145deg, #f7f7f9 0%, #f2f3f6 58%, #f5f6f8 100%);
        }

        .light .spatial-backdrop::before {
          background: linear-gradient(
            104deg,
            transparent 23%,
            rgba(111, 129, 227, 0.035) 43%,
            rgba(105, 200, 226, 0.07) 50%,
            rgba(126, 111, 210, 0.025) 57%,
            transparent 76%
          );
          opacity: 0.8;
        }

        .light .spatial-backdrop::after {
          background:
            linear-gradient(115deg, transparent 0 48.5%, rgba(83, 102, 181, 0.018) 50%, transparent 51.5%),
            linear-gradient(180deg, rgba(255, 255, 255, 0.42), transparent 25%);
        }

        [data-spatial-surface] {
          isolation: isolate;
        }

        [data-spatial-surface="glass"]::before,
        [data-spatial-surface="thick"]::before,
        [data-spatial-surface="clear"]::before {
          position: absolute;
          inset: 0;
          z-index: -1;
          border-radius: inherit;
          pointer-events: none;
          content: "";
          background:
            radial-gradient(80% 42% at 12% 0%, rgba(255, 255, 255, 0.13), transparent 63%),
            linear-gradient(128deg, rgba(255, 255, 255, 0.05), transparent 24% 78%, rgba(108, 132, 255, 0.045));
        }

        [data-spatial-surface="glass"]::after,
        [data-spatial-surface="thick"]::after,
        [data-spatial-surface="clear"]::after {
          position: absolute;
          inset: 0;
          z-index: -1;
          border-radius: inherit;
          box-shadow:
            inset -1px -1px 0 rgba(0, 0, 0, 0.2),
            inset 1px 0 0 rgba(255, 255, 255, 0.025);
          pointer-events: none;
          content: "";
        }

        [data-spatial-surface="glass"] {
          border-color: transparent !important;
          background:
            radial-gradient(120% 95% at 7% -18%, rgba(92, 113, 231, 0.13), transparent 48%) padding-box,
            linear-gradient(150deg, rgba(28, 31, 39, 0.74), rgba(11, 14, 20, 0.64)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.24), rgba(255, 255, 255, 0.06) 42%, rgba(111, 135, 255, 0.15) 100%) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.12),
            inset 0 -1px 0 rgba(0, 0, 0, 0.13),
            0 2px 3px rgba(0, 0, 0, 0.24),
            0 22px 54px rgba(0, 0, 0, 0.2) !important;
          -webkit-backdrop-filter: blur(32px) saturate(165%);
          backdrop-filter: blur(32px) saturate(165%);
        }

        .light [data-spatial-surface="glass"] {
          border-color: transparent !important;
          background:
            radial-gradient(120% 95% at 8% -18%, rgba(255, 255, 255, 0.88), transparent 47%) padding-box,
            linear-gradient(150deg, rgba(251, 252, 255, 0.7), rgba(239, 242, 248, 0.56)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.98), rgba(130, 143, 168, 0.18) 50%, rgba(91, 114, 215, 0.22) 100%) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.92),
            inset 0 -1px 0 rgba(91, 105, 130, 0.08),
            0 2px 3px rgba(56, 67, 88, 0.06),
            0 22px 54px rgba(58, 70, 96, 0.11) !important;
        }

        [data-spatial-release="danger"] {
          border-color: rgba(240, 111, 115, 0.38) !important;
        }

        [data-spatial-release="warning"] {
          border-color: rgba(215, 166, 60, 0.3) !important;
        }

        .light [data-spatial-release="danger"] {
          border-color: rgba(200, 62, 72, 0.3) !important;
        }

        .light [data-spatial-release="warning"] {
          border-color: rgba(166, 110, 10, 0.28) !important;
        }

        [data-spatial-surface="thick"] {
          border-color: transparent !important;
          background:
            radial-gradient(110% 85% at 8% -16%, rgba(94, 114, 232, 0.12), transparent 45%) padding-box,
            linear-gradient(150deg, rgba(27, 30, 38, 0.91), rgba(10, 13, 18, 0.86)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0.065) 48%, rgba(102, 128, 250, 0.16)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.13),
            inset 0 -1px 0 rgba(0, 0, 0, 0.16),
            0 28px 76px rgba(0, 0, 0, 0.34) !important;
          -webkit-backdrop-filter: blur(38px) saturate(160%);
          backdrop-filter: blur(38px) saturate(160%);
        }

        .light [data-spatial-surface="thick"] {
          border-color: transparent !important;
          background:
            radial-gradient(110% 85% at 8% -16%, rgba(255, 255, 255, 0.94), transparent 46%) padding-box,
            linear-gradient(150deg, rgba(253, 253, 255, 0.88), rgba(241, 244, 249, 0.78)) padding-box,
            linear-gradient(135deg, white, rgba(128, 142, 169, 0.2) 52%, rgba(91, 113, 213, 0.2)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.98),
            inset 0 -1px 0 rgba(87, 102, 128, 0.08),
            0 28px 76px rgba(54, 65, 88, 0.16) !important;
        }

        .light [data-spatial-video][data-spatial-surface="thick"] {
          border-color: rgba(255, 255, 255, 0.14) !important;
          background: linear-gradient(150deg, rgba(24, 30, 40, 0.94), rgba(9, 12, 18, 0.9)) !important;
          color: #ffffff !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.1),
            0 24px 70px rgba(0, 0, 0, 0.38) !important;
        }

        [data-spatial-surface="clear"] {
          border-color: transparent !important;
          background:
            linear-gradient(150deg, rgba(24, 27, 35, 0.5), rgba(7, 9, 13, 0.4)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.28), rgba(255, 255, 255, 0.07) 58%, rgba(116, 139, 255, 0.16)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.14),
            0 12px 32px rgba(0, 0, 0, 0.22) !important;
          -webkit-backdrop-filter: blur(24px) saturate(160%);
          backdrop-filter: blur(24px) saturate(160%);
        }

        [data-spatial-surface="content"] {
          border-color: transparent !important;
          background:
            linear-gradient(154deg, rgba(20, 23, 30, 0.94), rgba(13, 16, 22, 0.92)) padding-box,
            linear-gradient(138deg, rgba(255, 255, 255, 0.13), rgba(255, 255, 255, 0.045) 54%, rgba(87, 105, 160, 0.09)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.055),
            0 1px 2px rgba(0, 0, 0, 0.26),
            0 10px 28px rgba(0, 0, 0, 0.12) !important;
        }

        .light [data-spatial-surface="content"] {
          border-color: transparent !important;
          background:
            linear-gradient(154deg, rgba(255, 255, 255, 0.94), rgba(247, 248, 251, 0.9)) padding-box,
            linear-gradient(138deg, rgba(255, 255, 255, 0.99), rgba(129, 141, 162, 0.17) 56%, rgba(91, 109, 171, 0.11)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.98),
            0 1px 2px rgba(45, 54, 72, 0.06),
            0 10px 28px rgba(54, 65, 88, 0.055) !important;
        }

        [data-spatial-workbench="studio"] [data-spatial-progress],
        [data-spatial-workbench="tasks"] [data-spatial-surface="content"] {
          border: 0 !important;
          border-radius: 0 !important;
          background: transparent !important;
          box-shadow: none !important;
          -webkit-backdrop-filter: none;
          backdrop-filter: none;
        }

        [data-spatial-workbench="studio"] [data-spatial-progress]::before,
        [data-spatial-workbench="studio"] [data-spatial-progress]::after {
          display: none;
        }

        [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
          box-shadow:
            inset 0 1px 1px rgba(0, 0, 0, 0.22),
            0 1px 0 rgba(255, 255, 255, 0.025);
          transition:
            border-color 200ms ease,
            box-shadow 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
            background-color 200ms ease;
        }

        [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]):focus {
          box-shadow:
            0 0 0 3px rgba(99, 117, 245, 0.15),
            inset 0 1px 1px rgba(0, 0, 0, 0.18);
        }

        .light [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
          box-shadow:
            inset 0 1px 2px rgba(62, 75, 102, 0.08),
            0 1px 0 white;
        }

        .light [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]):focus {
          box-shadow:
            0 0 0 3px rgba(75, 95, 221, 0.13),
            inset 0 1px 2px rgba(62, 75, 102, 0.06);
        }

        [data-spatial-segment] {
          border-color: transparent !important;
          background:
            linear-gradient(150deg, rgba(19, 22, 29, 0.62), rgba(7, 9, 13, 0.48)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.2), rgba(255, 255, 255, 0.055) 55%, rgba(109, 132, 242, 0.13)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.09),
            inset 0 -1px 0 rgba(0, 0, 0, 0.14),
            0 10px 26px rgba(0, 0, 0, 0.12);
          -webkit-backdrop-filter: blur(26px) saturate(160%);
          backdrop-filter: blur(26px) saturate(160%);
        }

        .light [data-spatial-segment] {
          border-color: transparent !important;
          background:
            linear-gradient(150deg, rgba(255, 255, 255, 0.68), rgba(239, 242, 247, 0.52)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.98), rgba(126, 139, 163, 0.18) 56%, rgba(83, 104, 197, 0.16)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.94),
            inset 0 -1px 0 rgba(84, 99, 125, 0.065),
            0 10px 26px rgba(58, 70, 94, 0.08);
        }

        [data-spatial-segment-indicator] {
          background:
            radial-gradient(120% 100% at 15% 0%, rgba(145, 161, 255, 0.13), transparent 54%),
            linear-gradient(180deg, rgba(255, 255, 255, 0.16), rgba(255, 255, 255, 0.07));
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.19),
            inset 0 -1px 0 rgba(0, 0, 0, 0.12),
            0 6px 16px rgba(0, 0, 0, 0.16),
            0 0 0 1px rgba(255, 255, 255, 0.075);
        }

        .light [data-spatial-segment-indicator] {
          background:
            radial-gradient(120% 100% at 15% 0%, white, transparent 58%),
            linear-gradient(180deg, rgba(255, 255, 255, 0.94), rgba(245, 247, 251, 0.78));
          box-shadow:
            inset 0 1px 0 white,
            inset 0 -1px 0 rgba(94, 108, 135, 0.075),
            0 6px 16px rgba(57, 69, 93, 0.11),
            0 0 0 1px rgba(102, 116, 144, 0.1);
        }

        [data-spatial-progress-map] {
          border-color: transparent !important;
          background:
            radial-gradient(90% 130% at 2% -18%, rgba(101, 124, 247, 0.2), transparent 51%) padding-box,
            radial-gradient(72% 120% at 104% 118%, rgba(44, 185, 132, 0.1), transparent 54%) padding-box,
            linear-gradient(150deg, rgba(17, 21, 29, 0.58), rgba(7, 10, 15, 0.46)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.25), rgba(255, 255, 255, 0.06) 52%, rgba(112, 137, 255, 0.2)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.12),
            inset 0 -1px 0 rgba(0, 0, 0, 0.18),
            0 8px 22px rgba(0, 0, 0, 0.13) !important;
          -webkit-backdrop-filter: blur(20px) saturate(150%);
          backdrop-filter: blur(20px) saturate(150%);
        }

        .light [data-spatial-progress-map] {
          background:
            radial-gradient(90% 130% at 2% -18%, rgba(255, 255, 255, 0.92), transparent 52%) padding-box,
            radial-gradient(72% 120% at 104% 118%, rgba(85, 173, 144, 0.08), transparent 55%) padding-box,
            linear-gradient(150deg, rgba(255, 255, 255, 0.5), rgba(230, 235, 244, 0.38)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.98), rgba(118, 132, 157, 0.22) 54%, rgba(79, 104, 215, 0.2)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.96),
            inset 0 -1px 0 rgba(77, 91, 117, 0.08),
            0 8px 22px rgba(56, 68, 93, 0.085) !important;
        }

        [data-spatial-status-cell] {
          --forge-status: 146 154 167;
          border-color: rgb(var(--forge-status) / 0.25) !important;
          background:
            radial-gradient(95% 80% at 16% 0%, rgba(255, 255, 255, 0.075), transparent 54%),
            linear-gradient(155deg, rgb(var(--forge-status) / 0.045), rgba(255, 255, 255, 0.008)) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.075),
            inset 0 -1px 0 rgba(0, 0, 0, 0.11) !important;
          transition:
            border-color 240ms ease,
            background-color 240ms ease,
            color 200ms ease;
        }

        .light [data-spatial-status-cell] {
          background:
            radial-gradient(95% 80% at 16% 0%, rgba(255, 255, 255, 0.8), transparent 56%),
            linear-gradient(155deg, rgb(var(--forge-status) / 0.055), rgba(255, 255, 255, 0.18)) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.82),
            inset 0 -1px 0 rgba(67, 80, 104, 0.055) !important;
        }

        [data-spatial-status-cell][data-status="done"] {
          --forge-status: 53 185 130;
        }

        [data-spatial-status-cell][data-status="running"] {
          --forge-status: 99 135 255;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.095),
            inset 0 -1px 0 rgba(29, 45, 112, 0.14),
            0 0 0 1px rgba(99, 135, 255, 0.045) !important;
        }

        [data-spatial-status-cell][data-status="failed"] {
          --forge-status: 240 111 115;
          border-style: solid !important;
        }

        [data-spatial-status-cell][data-status="queued"] {
          --forge-status: 146 154 167;
          border-style: dashed !important;
        }

        [data-spatial-status-progress] {
          background: rgb(var(--forge-status) / 0.9);
          box-shadow: 0 0 8px rgb(var(--forge-status) / 0.45);
        }

        [data-spatial-status-cell][data-status="done"] [data-spatial-status-progress] {
          right: 0.25rem;
        }

        [data-spatial-status-cell][data-status="failed"] [data-spatial-status-progress],
        [data-spatial-status-cell][data-status="queued"] [data-spatial-status-progress] {
          right: auto;
          width: 0.28rem;
        }

        [data-spatial-control],
        [data-spatial-primary],
        [data-spatial-lift] {
          -webkit-tap-highlight-color: transparent;
          transition:
            transform 220ms var(--forge-ease, cubic-bezier(0.22, 1, 0.36, 1)),
            box-shadow 220ms var(--forge-ease, cubic-bezier(0.22, 1, 0.36, 1)),
            border-color 240ms ease,
            background-color 240ms ease,
            color 180ms ease,
            opacity 180ms ease !important;
        }

        [data-spatial-primary] {
          border: 1px solid transparent !important;
          border-radius: 12px !important;
          background:
            radial-gradient(110% 130% at 16% -25%, rgba(255, 255, 255, 0.36), transparent 43%) padding-box,
            linear-gradient(180deg, rgba(99, 124, 245, 0.74), rgba(63, 84, 210, 0.56)) padding-box,
            linear-gradient(135deg, rgba(214, 225, 255, 0.68), rgba(91, 115, 231, 0.48) 55%, rgba(24, 37, 120, 0.56)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.35),
            inset 0 -1px 0 rgba(23, 34, 112, 0.22),
            0 3px 9px rgba(48, 67, 177, 0.19),
            0 1px 2px rgba(0, 0, 0, 0.2);
          -webkit-backdrop-filter: blur(16px) saturate(150%);
          backdrop-filter: blur(16px) saturate(150%);
        }

        .light [data-spatial-primary] {
          background:
            radial-gradient(110% 130% at 16% -25%, rgba(255, 255, 255, 0.38), transparent 43%) padding-box,
            linear-gradient(180deg, rgba(91, 116, 237, 0.8), rgba(58, 78, 197, 0.65)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.86), rgba(67, 91, 207, 0.36) 56%, rgba(32, 48, 132, 0.42)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.34),
            inset 0 -1px 0 rgba(30, 42, 125, 0.18),
            0 3px 9px rgba(55, 74, 183, 0.16),
            0 1px 2px rgba(43, 50, 83, 0.12);
        }

        [data-spatial-button="glass"] {
          border: 1px solid transparent !important;
          border-radius: 11px !important;
          background:
            radial-gradient(100% 100% at 16% -20%, rgba(255, 255, 255, 0.07), transparent 50%) padding-box,
            linear-gradient(180deg, rgba(255, 255, 255, 0.035), rgba(255, 255, 255, 0.008)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.2), rgba(255, 255, 255, 0.04) 58%, rgba(111, 133, 238, 0.14)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.12),
            inset 0 -1px 0 rgba(0, 0, 0, 0.1),
            0 2px 6px rgba(0, 0, 0, 0.07) !important;
          -webkit-backdrop-filter: blur(20px) saturate(155%);
          backdrop-filter: blur(20px) saturate(155%);
        }

        .light [data-spatial-button="glass"] {
          background:
            radial-gradient(100% 100% at 16% -20%, rgba(255, 255, 255, 0.96), transparent 54%) padding-box,
            linear-gradient(180deg, rgba(255, 255, 255, 0.42), rgba(231, 235, 243, 0.18)) padding-box,
            linear-gradient(135deg, rgba(255, 255, 255, 0.98), rgba(115, 130, 157, 0.21) 58%, rgba(85, 106, 199, 0.16)) border-box !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.96),
            inset 0 -1px 0 rgba(81, 96, 123, 0.06),
            0 2px 6px rgba(55, 67, 91, 0.055) !important;
        }

        [data-spatial-primary]:disabled {
          border-color: rgba(255, 255, 255, 0.07) !important;
          background: #2a303a !important;
          color: #818a97 !important;
          box-shadow: none !important;
        }

        .light [data-spatial-primary]:disabled {
          border-color: rgba(98, 111, 137, 0.08) !important;
          background: #e4e8ee !important;
          color: #7a8492 !important;
        }

        [data-spatial-reveal]:not([hidden]) {
          animation: spatial-reveal 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
        }

        [data-spatial-overlay][data-state="open"] {
          animation: spatial-overlay-in 220ms ease-out both;
        }

        [data-spatial-overlay][data-state="closed"] {
          animation: spatial-overlay-out 170ms ease-in both;
        }

        [data-spatial-popover][data-state="open"] {
          animation: spatial-popover-in 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
          transform-origin: var(--radix-dialog-content-transform-origin, var(--radix-dropdown-menu-content-transform-origin, center));
        }

        [data-spatial-popover][data-state="closed"] {
          animation: spatial-popover-out 180ms ease-in both;
        }

        @media (hover: hover) and (pointer: fine) {
          [data-spatial-primary]:not(:disabled):hover {
            transform: translateY(-1px);
            box-shadow:
              inset 0 1px 0 rgba(255, 255, 255, 0.39),
              inset 0 -1px 0 rgba(25, 36, 120, 0.22),
              0 7px 17px rgba(54, 77, 211, 0.25),
              0 1px 3px rgba(0, 0, 0, 0.18) !important;
          }

          [data-spatial-lift]:not(:disabled):hover,
          [data-spatial-button="glass"]:not(:disabled):hover {
            transform: translateY(-1px);
          }
        }

        [data-spatial-control]:not(:disabled):active,
        [data-spatial-primary]:not(:disabled):active,
        [data-spatial-lift]:not(:disabled):active {
          transform: translateY(0.5px) scale(0.995);
          box-shadow:
            inset 0 1px 1px rgba(0, 0, 0, 0.13),
            0 1px 3px rgba(0, 0, 0, 0.08) !important;
          transition-duration: 80ms !important;
        }

        [data-spatial-control]:disabled,
        [data-spatial-primary]:disabled,
        [data-spatial-lift]:disabled {
          filter: none;
          transform: none;
        }

        [data-spatial-control]:focus-visible,
        [data-spatial-primary]:focus-visible,
        [data-spatial-lift]:focus-visible,
        [data-spatial-segment] [role="tab"]:focus-visible {
          outline: 2px solid #8e9aff;
          outline-offset: 2px;
        }

        .light [data-spatial-control]:focus-visible,
        .light [data-spatial-primary]:focus-visible,
        .light [data-spatial-lift]:focus-visible,
        .light [data-spatial-segment] [role="tab"]:focus-visible {
          outline-color: #4b5fdd;
        }

        @keyframes spatial-reveal {
          from {
            opacity: 0;
            transform: translateY(4px) scale(0.998);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }

        @keyframes spatial-overlay-in {
          from { opacity: 0; }
          to { opacity: 1; }
        }

        @keyframes spatial-overlay-out {
          from { opacity: 1; }
          to { opacity: 0; }
        }

        @keyframes spatial-popover-in {
          from {
            opacity: 0;
            scale: 0.975;
          }
          to {
            opacity: 1;
            scale: 1;
          }
        }

        @keyframes spatial-popover-out {
          from {
            opacity: 1;
            scale: 1;
          }
          to {
            opacity: 0;
            scale: 0.985;
          }
        }

        @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
          [data-spatial-surface="glass"],
          [data-spatial-surface="thick"],
          [data-spatial-surface="clear"],
          [data-spatial-surface="content"],
          [data-spatial-segment],
          [data-spatial-progress-map],
          [data-spatial-status-cell],
          [data-spatial-button="glass"],
          [data-spatial-casting-caption] {
            -webkit-backdrop-filter: none;
            backdrop-filter: none;
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.2) !important;
          }

          .light [data-spatial-surface="glass"],
          .light [data-spatial-surface="thick"]:not([data-spatial-video]),
          .light [data-spatial-surface="content"],
          .light [data-spatial-segment],
          .light [data-spatial-progress-map],
          .light [data-spatial-status-cell],
          .light [data-spatial-button="glass"],
          .light [data-spatial-casting-caption] {
            background: #ffffff !important;
            border-color: #cfd6e1 !important;
          }

          .light [data-spatial-surface="clear"],
          .light [data-spatial-video][data-spatial-surface="thick"] {
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.2) !important;
          }

          [data-spatial-primary] {
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
            background: #4052bd !important;
            border-color: rgba(180, 194, 255, 0.62) !important;
            box-shadow: none !important;
          }

          .light [data-spatial-primary] {
            background: #4b5fd2 !important;
            border-color: #3145ac !important;
          }
        }

        @supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
          [data-spatial-surface="glass"],
          [data-spatial-surface="thick"],
          [data-spatial-surface="clear"],
          [data-spatial-surface="content"],
          [data-spatial-segment],
          [data-spatial-progress-map],
          [data-spatial-status-cell],
          [data-spatial-button="glass"],
          [data-spatial-casting-caption] {
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.2) !important;
          }

          .light [data-spatial-surface="glass"],
          .light [data-spatial-surface="thick"]:not([data-spatial-video]),
          .light [data-spatial-surface="content"],
          .light [data-spatial-segment],
          .light [data-spatial-progress-map],
          .light [data-spatial-status-cell],
          .light [data-spatial-button="glass"],
          .light [data-spatial-casting-caption] {
            background: #ffffff !important;
            border-color: #cfd6e1 !important;
          }

          .light [data-spatial-surface="clear"],
          .light [data-spatial-video][data-spatial-surface="thick"] {
            background: #11161d !important;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          [data-spatial-reveal],
          [data-spatial-overlay],
          [data-spatial-popover] {
            animation: none !important;
          }

          [data-spatial-control],
          [data-spatial-primary],
          [data-spatial-lift],
          [data-spatial-status-cell] {
            transform: none !important;
            transition: none !important;
          }

          [data-spatial-segment-indicator] {
            transition: none !important;
          }
        }

        @media (forced-colors: active) {
          [data-spatial-surface],
          [data-spatial-segment],
          [data-spatial-progress-map],
          [data-spatial-status-cell],
          [data-spatial-button],
          [data-spatial-casting-caption],
          [data-spatial-primary],
          [data-spatial-primary]:disabled,
          .light [data-spatial-surface],
          .light [data-spatial-segment],
          .light [data-spatial-progress-map],
          .light [data-spatial-status-cell],
          .light [data-spatial-button],
          .light [data-spatial-casting-caption],
          .light [data-spatial-primary],
          .light [data-spatial-primary]:disabled {
            border: 1px solid CanvasText !important;
            background: Canvas !important;
            color: CanvasText !important;
            box-shadow: none !important;
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
          }

          [data-spatial-status-progress],
          [data-spatial-progress-fill] {
            background: Highlight !important;
            box-shadow: none !important;
          }

          .peer:focus-visible + [data-spatial-casting-option] {
            outline: 2px solid Highlight !important;
            outline-offset: 2px !important;
          }

          [data-spatial-segment-indicator],
          .light [data-spatial-segment-indicator] {
            border: 2px solid Highlight !important;
            background: transparent !important;
            box-shadow: none !important;
          }
        }
      `}</style>
    </>
  );
}
