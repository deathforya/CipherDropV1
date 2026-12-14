import React,{useEffect,useState} from "react";
const KEY="cipherdrop-install-dismissed-v3";
const COOLDOWN=24*60*60*1000;
export function mobilePlatform(nav){
 if(/iPhone|iPad|iPod/i.test(nav.userAgent||"")||(nav.platform==="MacIntel"&&nav.maxTouchPoints>1))return "ios";
 if(/Android/i.test(nav.userAgent||""))return "android";
 return "";
}
export function shouldShowInstallHint(nav,win,storage){
 if(!mobilePlatform(nav)||nav.standalone===true||win.matchMedia?.("(display-mode: standalone)")?.matches)return false;
 try{const until=Number(storage?.getItem(KEY));return !Number.isFinite(until)||Date.now()>=until;}catch{return true;}
}
export default function IOSInstallHint({active=true}){
 const [visible,setVisible]=useState(false);
 const [prompt,setPrompt]=useState(null);
 const [guide,setGuide]=useState(false);
 const [busy,setBusy]=useState(false);
 const platform=mobilePlatform(navigator);
 useEffect(()=>{
  let storage;try{storage=window.localStorage;}catch{}
  if(!shouldShowInstallHint(navigator,window,storage))return;
  const onPrompt=e=>{e.preventDefault();setPrompt(e);};
  const onInstalled=()=>{setVisible(false);setPrompt(null);};
  window.addEventListener("beforeinstallprompt",onPrompt);
  window.addEventListener("appinstalled",onInstalled);
  const timer=setTimeout(()=>setVisible(true),900);
  return()=>{clearTimeout(timer);window.removeEventListener("beforeinstallprompt",onPrompt);window.removeEventListener("appinstalled",onInstalled);};
 },[]);
 const dismiss=()=>{setVisible(false);setGuide(false);try{localStorage.setItem(KEY,String(Date.now()+COOLDOWN));}catch{}};
 const install=async()=>{
  if(platform==="ios"){
   setGuide(true);
   if(typeof navigator.share!=="function")return;
   setBusy(true);
   try{await navigator.share({url:window.location.origin+"/"});}catch{/* User canceled or browser disallowed sharing; keep manual guide. */}finally{setBusy(false);}
   return;
  }
  if(!prompt){setGuide(v=>!v);return;}
  setBusy(true);
  try{await prompt.prompt();const choice=await prompt.userChoice;if(choice?.outcome==="accepted")setVisible(false);else setGuide(true);}
  catch{setGuide(true);}finally{setPrompt(null);setBusy(false);}
 };
 if(!active||!visible)return null;
 return <aside className="ios-install-hint" aria-label="Install CipherDrop">
  <img src="/logo192.png" alt="" width="38" height="38"/>
  <div className="ios-install-copy"><strong>Add CipherDrop</strong><span>Quick access from your Home Screen.</span>
   <button type="button" className="install-action" onClick={install} disabled={busy} aria-expanded={guide}>{busy?"Opening…":platform==="android"?"Install App":"Add to Home Screen"}</button>
   {guide&&<ol className="install-steps">{platform==="ios"?<><li>Tap Share (square with up arrow).</li><li>In Chrome, use the Share icon in the address bar or browser menu. In Safari, use Share in the toolbar or page menu.</li><li>Choose Add to Home Screen, then Add.</li></>:<><li>Open the browser menu (three dots).</li><li>Tap Install app or Add to Home screen.</li><li>Confirm the installation.</li></>}</ol>}
  </div><button type="button" onClick={dismiss} aria-label="Dismiss install hint">×</button>
 </aside>;
}
