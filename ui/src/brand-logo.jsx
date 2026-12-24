import React, { useEffect, useState } from "react";
import logo from "./logo.png";
import claudeLogo from "./claude-logo.svg";
import { readBrandIcon } from "./brand-icon.mjs";

export function useBrandIcon() {
  const [icon, setIcon] = useState(readBrandIcon);
  useEffect(() => {
    const sync = () => setIcon(readBrandIcon());
    window.addEventListener("cage-brand-icon", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("cage-brand-icon", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return icon;
}

export function BrandLogo({ className }) {
  const icon = useBrandIcon();
  return <img className={className} src={icon === "claude" ? claudeLogo : logo} alt="" draggable={false} />;
}
