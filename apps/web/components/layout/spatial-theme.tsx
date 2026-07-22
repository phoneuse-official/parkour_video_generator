export function SpatialTheme() {
  return (
    <>
      <div className="spatial-backdrop" aria-hidden="true" />

      <style jsx global>{`
        [data-spatial-shell] {
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", Inter, ui-sans-serif, system-ui, sans-serif;
          --forge-ease: cubic-bezier(0.22, 1, 0.36, 1);
          --color-background: #090d13;
          --color-foreground: #f3f5f7;
          --color-card: rgb(16 22 30 / 0.52);
          --color-card-foreground: #f3f5f7;
          --color-popover: rgb(17 23 32 / 0.94);
          --color-popover-foreground: #f3f5f7;
          --color-primary: #667cf3;
          --color-primary-foreground: #ffffff;
          --color-secondary: rgb(255 255 255 / 0.055);
          --color-secondary-foreground: #e8ecf2;
          --color-muted: rgb(255 255 255 / 0.06);
          --color-muted-foreground: #b5beca;
          --color-accent: #667cf3;
          --color-accent-foreground: #ffffff;
          --color-destructive: #e66a73;
          --color-destructive-foreground: #ffffff;
          --color-border: rgb(255 255 255 / 0.11);
          --color-input: rgb(255 255 255 / 0.13);
          --color-ring: #8e9aff;
          --color-success: #35b982;
          --color-warning: #c9962d;
          --color-info: #667cf3;
          -webkit-font-smoothing: auto;
          text-rendering: optimizeLegibility;
          font-weight: 450;
        }

        .light [data-spatial-shell] {
          --forge-light-ink: #202630;
          --forge-light-ink-secondary: #526071;
          --forge-light-ink-muted: #687383;
          --forge-light-accent: 78 99 198;
          --forge-light-success: 22 122 83;
          --forge-light-danger: 181 58 69;
          --forge-light-warning: 149 108 18;
          --color-background: #f2f3f5;
          --color-foreground: #202630;
          --color-card: rgb(255 255 255 / 0.56);
          --color-card-foreground: #202630;
          --color-popover: rgb(255 255 255 / 0.94);
          --color-popover-foreground: #202630;
          --color-primary: #4e63c6;
          --color-primary-foreground: #ffffff;
          --color-secondary: rgb(255 255 255 / 0.42);
          --color-secondary-foreground: #344154;
          --color-muted: rgb(31 41 55 / 0.055);
          --color-muted-foreground: #687383;
          --color-accent: #4e63c6;
          --color-accent-foreground: #ffffff;
          --color-destructive: #b53a45;
          --color-destructive-foreground: #ffffff;
          --color-border: rgb(31 41 55 / 0.11);
          --color-input: rgb(31 41 55 / 0.12);
          --color-ring: #4e63c6;
          --color-success: #167a53;
          --color-warning: #956c12;
          --color-info: #4e63c6;
        }

        [data-spatial-shell] :is(.bg-card, .bg-background) {
          background-image: none !important;
        }

        [data-spatial-shell] .bg-card {
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.09);
          -webkit-backdrop-filter: blur(18px) saturate(114%);
          backdrop-filter: blur(18px) saturate(114%);
        }

        .light [data-spatial-shell] .bg-card {
          box-shadow: 0 8px 24px rgba(31, 41, 55, 0.055);
        }

        [data-spatial-page] {
          color: var(--color-foreground);
        }

        [data-spatial-shell] .text-xs {
          font-size: 0.8125rem !important;
          line-height: 1.25rem !important;
        }

        [data-spatial-shell] .text-sm {
          font-size: 0.9375rem !important;
          line-height: 1.45rem !important;
        }

        [data-spatial-shell] :is([class~="text-[10px]"], [class~="text-[11px]"]) {
          font-size: 0.75rem !important;
          line-height: 1.1rem !important;
        }

        [data-spatial-shell] :is(
          [class~="text-[#8993A1]"],
          [class~="text-[#929CAA]"],
          [class~="text-[#A4ADB8]"]
        ) {
          color: #b8c1cd !important;
        }

        .light [data-spatial-shell] :is(
          [class~="text-[#8993A1]"],
          [class~="text-[#929CAA]"],
          [class~="text-[#A4ADB8]"]
        ) {
          color: #526071 !important;
        }

        [data-spatial-page-header] h1 {
          letter-spacing: -0.025em;
        }

        .spatial-backdrop {
          position: fixed;
          inset: 0;
          z-index: 0;
          overflow: hidden;
          pointer-events: none;
          background: #0c121a;
        }

        .light .spatial-backdrop {
          background: #f2f3f5;
        }

        [data-spatial-surface] {
          isolation: isolate;
        }

        [data-spatial-surface="glass"] {
          border-color: rgba(255, 255, 255, 0.15) !important;
          background: rgba(22, 29, 39, 0.58) !important;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14) !important;
          -webkit-backdrop-filter: blur(22px) saturate(118%);
          backdrop-filter: blur(22px) saturate(118%);
        }

        .light [data-spatial-surface="glass"] {
          border-color: rgba(31, 41, 55, 0.12) !important;
          background: rgba(255, 255, 255, 0.5) !important;
          box-shadow: 0 10px 30px rgba(31, 41, 55, 0.07) !important;
          -webkit-backdrop-filter: blur(22px) saturate(114%);
          backdrop-filter: blur(22px) saturate(114%);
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
          border-color: rgba(255, 255, 255, 0.14) !important;
          background: rgba(14, 19, 27, 0.7) !important;
          box-shadow: 0 16px 44px rgba(0, 0, 0, 0.24) !important;
          -webkit-backdrop-filter: blur(28px) saturate(116%);
          backdrop-filter: blur(28px) saturate(116%);
        }

        .light [data-spatial-surface="thick"] {
          border-color: rgba(31, 41, 55, 0.14) !important;
          background: rgba(255, 255, 255, 0.7) !important;
          box-shadow: 0 14px 38px rgba(31, 41, 55, 0.09) !important;
        }

        .light [data-spatial-video][data-spatial-surface="thick"] {
          border-color: rgba(255, 255, 255, 0.14) !important;
          background: rgba(9, 12, 18, 0.94) !important;
          color: #ffffff !important;
          box-shadow: 0 20px 52px rgba(0, 0, 0, 0.34) !important;
        }

        [data-spatial-surface="clear"] {
          border-color: rgba(255, 255, 255, 0.1) !important;
          background: rgba(16, 22, 30, 0.26) !important;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.11) !important;
          -webkit-backdrop-filter: blur(18px) saturate(116%);
          backdrop-filter: blur(18px) saturate(116%);
        }

        .light [data-spatial-surface="clear"] {
          border-color: rgba(31, 41, 55, 0.1) !important;
          background: rgba(255, 255, 255, 0.3) !important;
          box-shadow: 0 6px 18px rgba(31, 41, 55, 0.05) !important;
        }

        [data-spatial-surface="content"] {
          border-color: rgba(255, 255, 255, 0.14) !important;
          background: rgba(18, 25, 34, 0.54) !important;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.09) !important;
          -webkit-backdrop-filter: blur(22px) saturate(116%);
          backdrop-filter: blur(22px) saturate(116%);
        }

        .light [data-spatial-surface="content"] {
          border-color: rgba(31, 41, 55, 0.12) !important;
          background: rgba(255, 255, 255, 0.54) !important;
          box-shadow: 0 8px 24px rgba(31, 41, 55, 0.055) !important;
        }

        [data-spatial-workbench="studio"] [data-spatial-progress] {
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

        [data-spatial-surface] [data-spatial-surface="glass"] {
          box-shadow: none !important;
          -webkit-backdrop-filter: blur(12px) saturate(112%);
          backdrop-filter: blur(12px) saturate(112%);
        }

        [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
          border-color: rgba(255, 255, 255, 0.13) !important;
          background: rgba(4, 9, 15, 0.3) !important;
          box-shadow: none;
          -webkit-backdrop-filter: blur(8px) saturate(110%);
          backdrop-filter: blur(8px) saturate(110%);
          transition:
            border-color 200ms ease,
            box-shadow 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
            background-color 200ms ease;
        }

        [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]):focus {
          outline: 2px solid rgba(99, 117, 245, 0.72);
          outline-offset: 2px;
          box-shadow: none;
        }

        .light [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
          border-color: rgba(31, 41, 55, 0.12) !important;
          background: rgba(255, 255, 255, 0.5) !important;
          box-shadow: none;
        }

        .light [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]):focus {
          outline-color: rgba(78, 99, 198, 0.62);
          box-shadow: none;
        }

        [data-spatial-inset] {
          border-color: rgba(255, 255, 255, 0.1) !important;
          background: rgba(4, 9, 15, 0.18) !important;
          box-shadow: none !important;
          -webkit-backdrop-filter: blur(8px) saturate(110%);
          backdrop-filter: blur(8px) saturate(110%);
        }

        .light [data-spatial-inset] {
          border-color: rgba(31, 41, 55, 0.1) !important;
          background: rgba(255, 255, 255, 0.24) !important;
        }

        [data-spatial-casting-caption] {
          border-color: rgba(255, 255, 255, 0.11) !important;
          background: rgba(8, 13, 20, 0.56) !important;
          box-shadow: none !important;
          -webkit-backdrop-filter: blur(8px) saturate(108%);
          backdrop-filter: blur(8px) saturate(108%);
        }

        .light [data-spatial-casting-caption] {
          border-color: rgba(31, 41, 55, 0.11) !important;
          background: rgba(255, 255, 255, 0.5) !important;
        }

        [data-spatial-segment] {
          border-color: rgba(255, 255, 255, 0.11) !important;
          background: rgba(4, 9, 15, 0.16) !important;
          box-shadow: none;
          -webkit-backdrop-filter: blur(8px) saturate(110%);
          backdrop-filter: blur(8px) saturate(110%);
        }

        .light [data-spatial-segment] {
          border-color: rgba(31, 41, 55, 0.11) !important;
          background: rgba(255, 255, 255, 0.34) !important;
        }

        [data-spatial-segment-indicator] {
          border: 1px solid rgba(255, 255, 255, 0.11);
          background: rgba(255, 255, 255, 0.055);
          box-shadow: none;
        }

        .light [data-spatial-segment-indicator] {
          border-color: rgba(78, 99, 198, 0.13);
          background: rgba(78, 99, 198, 0.07);
        }

        [data-spatial-progress-map] {
          border-color: rgba(255, 255, 255, 0.11) !important;
          background: rgba(7, 12, 19, 0.16) !important;
          box-shadow: none !important;
          -webkit-backdrop-filter: blur(8px) saturate(110%);
          backdrop-filter: blur(8px) saturate(110%);
        }

        .light [data-spatial-progress-map] {
          border-color: rgba(31, 41, 55, 0.11) !important;
          background: rgba(255, 255, 255, 0.26) !important;
        }

        [data-spatial-status-cell] {
          --forge-status: 146 154 167;
          border-color: rgb(var(--forge-status) / 0.16) !important;
          background: rgb(var(--forge-status) / 0.04) !important;
          box-shadow: none !important;
          transition:
            border-color 240ms ease,
            background-color 240ms ease,
            color 200ms ease;
        }

        .light [data-spatial-status-cell] {
          border-color: rgb(var(--forge-status) / 0.2) !important;
          background: rgb(var(--forge-status) / 0.055) !important;
          box-shadow: none !important;
        }

        [data-spatial-status-cell][data-status="done"] {
          --forge-status: 53 185 130;
        }

        .light [data-spatial-status-cell][data-status="done"] {
          --forge-status: 22 122 83;
          border-color: rgb(var(--forge-status) / 0.27) !important;
          background: rgb(var(--forge-status) / 0.08) !important;
        }

        [data-spatial-status-cell][data-status="running"] {
          --forge-status: 102 124 243;
          border-color: rgb(var(--forge-status) / 0.28) !important;
          box-shadow: none !important;
        }

        .light [data-spatial-status-cell][data-status="running"] {
          --forge-status: 78 99 198;
          border-color: rgb(var(--forge-status) / 0.28) !important;
          background: rgb(var(--forge-status) / 0.08) !important;
        }

        [data-spatial-status-cell][data-status="failed"] {
          --forge-status: 230 106 115;
          border-color: rgb(var(--forge-status) / 0.22) !important;
          border-style: solid !important;
        }

        .light [data-spatial-status-cell][data-status="failed"] {
          --forge-status: 181 58 69;
          border-color: rgb(var(--forge-status) / 0.23) !important;
          background: rgb(var(--forge-status) / 0.055) !important;
        }

        [data-spatial-status-cell][data-status="queued"] {
          --forge-status: 146 154 167;
          border-color: rgb(var(--forge-status) / 0.14) !important;
          border-style: solid !important;
        }

        .light [data-spatial-status-cell][data-status="queued"] {
          --forge-status: 31 41 55;
          border-color: rgb(var(--forge-status) / 0.16) !important;
          background: rgb(var(--forge-status) / 0.018) !important;
        }

        [data-spatial-status-progress] {
          background: rgb(var(--forge-status) / 0.9);
          box-shadow: none;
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
          border: 1px solid rgba(178, 190, 255, 0.32) !important;
          border-radius: 12px !important;
          background: rgba(76, 96, 218, 0.68) !important;
          box-shadow: 0 3px 10px rgba(43, 61, 170, 0.16);
          -webkit-backdrop-filter: blur(8px) saturate(112%);
          backdrop-filter: blur(8px) saturate(112%);
        }

        .light [data-spatial-primary] {
          border-color: rgba(48, 65, 150, 0.28) !important;
          background: rgba(78, 99, 198, 0.9) !important;
          box-shadow: 0 2px 8px rgba(44, 60, 142, 0.13);
        }

        [data-spatial-button="glass"] {
          border: 1px solid rgba(255, 255, 255, 0.12) !important;
          border-radius: 11px !important;
          background: rgba(255, 255, 255, 0.045) !important;
          box-shadow: none !important;
          -webkit-backdrop-filter: none;
          backdrop-filter: none;
        }

        .light [data-spatial-button="glass"] {
          border-color: rgba(31, 41, 55, 0.12) !important;
          background: rgba(255, 255, 255, 0.38) !important;
          box-shadow: none !important;
        }

        [data-spatial-primary]:disabled {
          border-color: rgba(255, 255, 255, 0.07) !important;
          background: rgba(42, 48, 58, 0.48) !important;
          color: #818a97 !important;
          box-shadow: none !important;
        }

        .light [data-spatial-primary]:disabled {
          border-color: rgba(31, 41, 55, 0.08) !important;
          background: rgba(228, 232, 238, 0.54) !important;
          color: #687383 !important;
        }

        [data-spatial-surface] [aria-current="page"] {
          border: 1px solid rgba(255, 255, 255, 0.11);
          background: rgba(255, 255, 255, 0.065) !important;
          box-shadow: none !important;
          -webkit-backdrop-filter: none;
          backdrop-filter: none;
        }

        .light [data-spatial-surface] [aria-current="page"] {
          border-color: rgba(78, 99, 198, 0.14);
          background: rgba(78, 99, 198, 0.075) !important;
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
            box-shadow: 0 4px 12px rgba(54, 77, 211, 0.18) !important;
          }

          [data-spatial-lift]:not(:disabled):hover {
            transform: translateY(-1px);
          }
        }

        [data-spatial-control]:not(:disabled):active,
        [data-spatial-primary]:not(:disabled):active,
        [data-spatial-lift]:not(:disabled):active {
          transform: translateY(0.5px) scale(0.995);
          box-shadow: none !important;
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
          outline-color: #4e63c6;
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
          [data-spatial-inset],
          [data-spatial-button="glass"],
          [data-spatial-casting-caption],
          [data-spatial-surface] [aria-current="page"] {
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.38) !important;
          }

          .light [data-spatial-surface="glass"],
          .light [data-spatial-surface="thick"]:not([data-spatial-video]),
          .light [data-spatial-surface="content"],
          .light [data-spatial-segment],
          .light [data-spatial-progress-map],
          .light [data-spatial-status-cell],
          .light [data-spatial-inset],
          .light [data-spatial-button="glass"],
          .light [data-spatial-casting-caption],
          .light [data-spatial-surface] [aria-current="page"] {
            background: #ffffff !important;
            border-color: #667085 !important;
          }

          .light [data-spatial-surface="clear"],
          .light [data-spatial-video][data-spatial-surface="thick"] {
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.2) !important;
          }

          [data-spatial-primary],
          [data-spatial-primary]:disabled {
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
            background: #4052bd !important;
            border-color: rgba(180, 194, 255, 0.62) !important;
            box-shadow: none !important;
          }

          .light [data-spatial-primary],
          .light [data-spatial-primary]:disabled {
            background: #4b5fd2 !important;
            border-color: #3145ac !important;
          }

          [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
            background: #0b1017 !important;
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
          }

          .light [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
            background: #ffffff !important;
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
          [data-spatial-inset],
          [data-spatial-button="glass"],
          [data-spatial-casting-caption],
          [data-spatial-surface] [aria-current="page"] {
            background: #11161d !important;
            border-color: rgba(255, 255, 255, 0.2) !important;
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
          }

          .light [data-spatial-surface="glass"],
          .light [data-spatial-surface="thick"]:not([data-spatial-video]),
          .light [data-spatial-surface="content"],
          .light [data-spatial-segment],
          .light [data-spatial-progress-map],
          .light [data-spatial-status-cell],
          .light [data-spatial-inset],
          .light [data-spatial-button="glass"],
          .light [data-spatial-casting-caption],
          .light [data-spatial-surface] [aria-current="page"] {
            background: #ffffff !important;
            border-color: #cfd6e1 !important;
          }

          .light [data-spatial-surface="clear"],
          .light [data-spatial-video][data-spatial-surface="thick"] {
            background: #11161d !important;
          }

          [data-spatial-primary],
          [data-spatial-primary]:disabled {
            background: #4052bd !important;
            border-color: rgba(180, 194, 255, 0.62) !important;
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
          }

          .light [data-spatial-primary],
          .light [data-spatial-primary]:disabled {
            background: #4b5fd2 !important;
            border-color: #3145ac !important;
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
          [data-spatial-inset],
          [data-spatial-button],
          [data-spatial-casting-caption],
          [data-spatial-primary],
          [data-spatial-primary]:disabled,
          .light [data-spatial-surface],
          .light [data-spatial-segment],
          .light [data-spatial-progress-map],
          .light [data-spatial-status-cell],
          .light [data-spatial-inset],
          .light [data-spatial-button],
          .light [data-spatial-casting-caption],
          .light [data-spatial-primary],
          .light [data-spatial-primary]:disabled,
          [data-spatial-surface] [aria-current="page"],
          [data-spatial-surface="content"] :is(input, textarea, select):not([type="checkbox"]):not([type="radio"]) {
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
