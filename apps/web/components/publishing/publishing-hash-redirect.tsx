"use client";

import { useEffect } from "react";

export function PublishingHashRedirect() {
  useEffect(() => {
    if (window.location.hash === "#publishing") {
      window.location.replace("/publishing-assets");
    }
  }, []);

  return <span id="publishing" className="sr-only" aria-hidden="true" />;
}
