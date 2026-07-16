export function SpatialTheme() {
  return (
    <>
      <div className="spatial-backdrop" aria-hidden="true" />

      <style jsx global>{`
        [data-spatial-shell] {
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", Inter, ui-sans-serif, system-ui, sans-serif;
        }

        .spatial-backdrop {
          position: fixed;
          inset: 0;
          z-index: 0;
          overflow: hidden;
          pointer-events: none;
          background:
            radial-gradient(circle at 48% -18%, rgba(112, 126, 255, 0.115), transparent 38rem),
            radial-gradient(circle at 104% 18%, rgba(64, 174, 255, 0.055), transparent 30rem),
            #080b10;
        }

        .light .spatial-backdrop {
          background:
            radial-gradient(circle at 48% -18%, rgba(111, 126, 255, 0.13), transparent 40rem),
            radial-gradient(circle at 104% 18%, rgba(71, 183, 255, 0.065), transparent 32rem),
            #f1f4f9;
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
          background: linear-gradient(
            132deg,
            rgba(255, 255, 255, 0.095),
            transparent 24%,
            transparent 72%,
            rgba(132, 147, 255, 0.045)
          );
        }

        [data-spatial-surface="glass"] {
          border-color: rgba(255, 255, 255, 0.105) !important;
          background: linear-gradient(145deg, rgba(24, 29, 39, 0.72), rgba(10, 13, 19, 0.58)) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.09),
            inset 0 -1px 0 rgba(255, 255, 255, 0.025),
            0 1px 1px rgba(0, 0, 0, 0.28),
            0 18px 50px rgba(0, 0, 0, 0.24) !important;
          -webkit-backdrop-filter: blur(26px) saturate(155%);
          backdrop-filter: blur(26px) saturate(155%);
        }

        .light [data-spatial-surface="glass"] {
          border-color: rgba(255, 255, 255, 0.86) !important;
          background: linear-gradient(145deg, rgba(255, 255, 255, 0.76), rgba(246, 249, 255, 0.62)) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.98),
            inset 0 -1px 0 rgba(114, 131, 164, 0.08),
            0 1px 2px rgba(36, 48, 70, 0.06),
            0 18px 48px rgba(58, 72, 100, 0.12) !important;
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
          border-color: rgba(255, 255, 255, 0.12) !important;
          background: linear-gradient(150deg, rgba(24, 30, 40, 0.9), rgba(11, 14, 20, 0.84)) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.1),
            0 24px 70px rgba(0, 0, 0, 0.38) !important;
          -webkit-backdrop-filter: blur(32px) saturate(145%);
          backdrop-filter: blur(32px) saturate(145%);
        }

        .light [data-spatial-surface="thick"] {
          border-color: rgba(255, 255, 255, 0.9) !important;
          background: linear-gradient(150deg, rgba(255, 255, 255, 0.9), rgba(247, 249, 253, 0.84)) !important;
          box-shadow:
            inset 0 1px 0 white,
            0 24px 70px rgba(50, 63, 89, 0.18) !important;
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
          border-color: rgba(255, 255, 255, 0.18) !important;
          background: rgba(13, 16, 23, 0.36) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.12),
            0 10px 30px rgba(0, 0, 0, 0.24) !important;
          -webkit-backdrop-filter: blur(18px) saturate(150%);
          backdrop-filter: blur(18px) saturate(150%);
        }

        [data-spatial-surface="content"] {
          border-color: rgba(255, 255, 255, 0.085) !important;
          background: linear-gradient(154deg, #141922, #10151d) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.06),
            0 1px 2px rgba(0, 0, 0, 0.3),
            0 12px 34px rgba(0, 0, 0, 0.16) !important;
        }

        .light [data-spatial-surface="content"] {
          border-color: rgba(255, 255, 255, 0.9) !important;
          background: #fcfdfe !important;
          box-shadow:
            inset 0 1px 0 white,
            0 1px 2px rgba(36, 48, 70, 0.07),
            0 12px 34px rgba(58, 72, 100, 0.07) !important;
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
          border-color: rgba(255, 255, 255, 0.1) !important;
          background: rgba(8, 11, 16, 0.48) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.065),
            0 10px 28px rgba(0, 0, 0, 0.13);
          -webkit-backdrop-filter: blur(22px) saturate(150%);
          backdrop-filter: blur(22px) saturate(150%);
        }

        .light [data-spatial-segment] {
          border-color: rgba(255, 255, 255, 0.88) !important;
          background: rgba(255, 255, 255, 0.56) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.96),
            0 10px 28px rgba(60, 75, 103, 0.09);
        }

        [data-spatial-segment-indicator] {
          background: linear-gradient(180deg, rgba(255, 255, 255, 0.18), rgba(255, 255, 255, 0.075));
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.16),
            0 5px 16px rgba(0, 0, 0, 0.18),
            0 0 0 1px rgba(255, 255, 255, 0.06);
        }

        .light [data-spatial-segment-indicator] {
          background: linear-gradient(180deg, rgba(255, 255, 255, 0.98), rgba(247, 249, 255, 0.86));
          box-shadow:
            inset 0 1px 0 white,
            0 5px 16px rgba(64, 78, 108, 0.12),
            0 0 0 1px rgba(109, 123, 151, 0.1);
        }

        [data-spatial-control],
        [data-spatial-primary],
        [data-spatial-lift] {
          -webkit-tap-highlight-color: transparent;
          transform: translateZ(0);
          transition:
            transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
            box-shadow 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
            border-color 240ms ease,
            background-color 240ms ease,
            color 180ms ease,
            opacity 180ms ease !important;
        }

        [data-spatial-primary] {
          border: 1px solid rgba(167, 177, 255, 0.35) !important;
          background: linear-gradient(180deg, #7485f7 0%, #5669e5 100%) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.32),
            inset 0 -1px 0 rgba(37, 43, 125, 0.18),
            0 8px 22px rgba(77, 93, 225, 0.21),
            0 1px 2px rgba(0, 0, 0, 0.2);
        }

        .light [data-spatial-primary] {
          background: linear-gradient(180deg, #6e80ee 0%, #5366dc 100%) !important;
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.32),
            inset 0 -1px 0 rgba(37, 43, 125, 0.14),
            0 8px 22px rgba(69, 84, 199, 0.19),
            0 1px 2px rgba(43, 50, 83, 0.15);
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
            transform: translateY(-1px) translateZ(0);
            filter: brightness(1.035);
          }

          [data-spatial-lift]:not(:disabled):hover {
            transform: translateY(-1px) translateZ(0);
          }
        }

        [data-spatial-control]:not(:disabled):active,
        [data-spatial-primary]:not(:disabled):active,
        [data-spatial-lift]:not(:disabled):active {
          transform: scale(0.975) translateZ(0);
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
          [data-spatial-segment] {
            -webkit-backdrop-filter: none;
            backdrop-filter: none;
            background: #11161d !important;
          }

          .light [data-spatial-surface="glass"],
          .light [data-spatial-surface="thick"]:not([data-spatial-video]),
          .light [data-spatial-segment] {
            background: #ffffff !important;
            border-color: #cfd6e1 !important;
          }

          .light [data-spatial-surface="clear"],
          .light [data-spatial-video][data-spatial-surface="thick"] {
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.2) !important;
          }
        }

        @supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
          [data-spatial-surface="glass"],
          [data-spatial-surface="thick"],
          [data-spatial-surface="clear"],
          [data-spatial-segment] {
            background: #11161d !important;
          }

          .light [data-spatial-surface="glass"],
          .light [data-spatial-surface="thick"]:not([data-spatial-video]),
          .light [data-spatial-segment] {
            background: #ffffff !important;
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
          [data-spatial-lift] {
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
          [data-spatial-primary],
          [data-spatial-primary]:disabled,
          .light [data-spatial-surface],
          .light [data-spatial-segment],
          .light [data-spatial-primary],
          .light [data-spatial-primary]:disabled {
            border: 1px solid CanvasText !important;
            background: Canvas !important;
            color: CanvasText !important;
            box-shadow: none !important;
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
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
