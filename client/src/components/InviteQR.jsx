import React, { useMemo } from "react";
import { inviteQR } from "../utils/inviteQR";

export default function InviteQR({ url }) {
  const matrix = useMemo(() => {
    try { return inviteQR(url); } catch { return null; }
  }, [url]);
  if (!matrix) return null;
  const path = matrix.flatMap((row,y) => row.map((v,x) => v ? "M"+(x+4)+" "+(y+4)+"h1v1h-1z" : "")).join("");
  return <figure className="invite-qr" title="Scan with the other device">
    <svg viewBox="0 0 45 45" role="img" aria-label="Scan to open transfer invite" shapeRendering="crispEdges">
      <rect width="45" height="45" fill="white"/>
      <path fill="#10251a" d={path}/>
    </svg>
    <figcaption>Scan to receive</figcaption>
  </figure>;
}
