import { useLayoutEffect, useRef } from "react";

// Carry painted positions across React's reorder, even if other items were
// still sliding when the pointer was released.
export function useReorderLanding(drag, axis) {
  const landing = useRef(null);
  const edge = axis === "X" ? "left" : "top";
  useLayoutEffect(() => {
    if (drag || !landing.current) return;
    const positions = landing.current;
    landing.current = null;
    const animations = [];
    for (const { node, position } of positions) {
      if (!node.isConnected) continue;
      const delta = position - node.getBoundingClientRect()[edge];
      if (Math.abs(delta) < 0.5) continue;
      animations.push(node.animate([
        { transform: `translate${axis}(${delta}px)` }, { transform: "none" },
      ], { duration: 150, easing: "cubic-bezier(.2,.8,.2,1)" }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [drag, axis, edge]);

  return nodes => {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      landing.current = nodes.map(node => ({ node, position: node.getBoundingClientRect()[edge] }));
    }
    for (const node of nodes) node.style.transform = "";
  };
}
