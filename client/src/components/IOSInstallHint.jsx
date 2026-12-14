import React, {useEffect,useState} from "react";
const KEY="cipherdrop-ios-install-dismissed";
export function shouldShowInstallHint(nav,win,storage){
  const ios=/iPhone|iPad|iPod/i.test(nav.userAgent || "") || (nav.platform==="MacIntel" && nav.maxTouchPoints>1);
  const standalone=nav.standalone===true || Boolean(win.matchMedia?.("(display-mode: standalone)").matches);
  if(!ios || standalone)return false;
  try{return storage?.getItem(KEY)!=="1";}catch{return true;}
}
export default function IOSInstallHint(){
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    let storage;
    try{storage=window.localStorage;}catch{}
    if(!shouldShowInstallHint(navigator,window,storage))return;
    const timer=setTimeout(()=>setVisible(true),900);
    return ()=>clearTimeout(timer);
  },[]);
  const dismiss=()=>{setVisible(false);try{localStorage.setItem(KEY,"1");}catch{}};
  if(!visible)return null;
  return <aside className="ios-install-hint" aria-label="Add CipherDrop to Home Screen">
    <img src="/logo192.png" alt="" width="38" height="38"/>
    <div className="ios-install-copy"><strong>Add CipherDrop</strong><span>In Safari, tap <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-label="Share" role="img"><path d="M12 15V3m-4 4 4-4 4 4M7 10H5v11h14V10h-2"/></svg> Share, then <b>Add to Home Screen.</b></span></div>
    <button type="button" onClick={dismiss} aria-label="Dismiss install hint">×</button>
  </aside>;
}
