import React,{useEffect,useState} from "react";

// Visual only: never generates or validates the actual transfer code.
export default function CodeOrbit({code="",mode="busy",label}){
 const [revealed,setRevealed]=useState(false);
 useEffect(()=>{
  if(mode!=="generated"){setRevealed(false);return;}
  const timer=setTimeout(()=>setRevealed(true),850);
  return()=>clearTimeout(timer);
 },[mode,code]);
 const settled=mode==="generated"&&revealed;
 return <div className={"code-orbit "+(settled?"code-orbit-settled":mode==="generated"?"code-orbit-reveal":"code-orbit-busy")} role="status" aria-label={mode==="generated"?"Transfer code: "+code:label}>
  <div className="code-orbit-stage" aria-hidden="true">
   <span className="code-orbit-halo"/>
   {Array.from({length:6},(_,i)=><span className="code-orbit-tile" key={i} style={{"--i":i,"--angle":(i*60-90)+"deg","--counter":(90-i*60)+"deg","--slot":(i-2.5)}}><span>{code[i]||"·"}</span></span>)}
  </div>
  {mode!=="generated"&&<span className="code-orbit-label" aria-hidden="true">{label}</span>}
 </div>;
}
