import React from "react";
import { inviteQR } from "../utils/inviteQR";
export default function InviteQR({url}) {
 const [open,setOpen]=React.useState(false);
 let matrix; try { if(open)matrix=inviteQR(url); } catch {}
 return <div className="invite-qr"><button type="button" className="sender-copy-btn" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?"Hide QR":"Show QR code"}</button>{open&&(matrix?<div className="invite-qr-paper"><svg viewBox="0 0 45 45" role="img" aria-label="Scan to open transfer invite" shapeRendering="crispEdges"><rect width="45" height="45" fill="white"/><path fill="#10251a" d={matrix.flatMap((row,y)=>row.map((v,x)=>v?"M"+(x+4)+" "+(y+4)+"h1v1h-1z":"")).join("")}/></svg><small>Scan with the other device</small></div>:<p>Invite URL is too long. Use Copy invite link.</p>)}</div>;
}
