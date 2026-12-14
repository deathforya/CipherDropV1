import React from "react";
import {act,fireEvent,render,screen} from "@testing-library/react";
import IOSInstallHint,{shouldShowInstallHint} from "./IOSInstallHint";
const browser={matchMedia:()=>({matches:false})},storage={getItem:()=>null};
test("supports iPhone, touch iPad and Android, not desktop",()=>{
 for(const nav of [{userAgent:"iPhone"},{userAgent:"Macintosh",platform:"MacIntel",maxTouchPoints:5},{userAgent:"Android"}])expect(shouldShowInstallHint(nav,browser,storage)).toBe(true);
 expect(shouldShowInstallHint({userAgent:"Windows"},browser,storage)).toBe(false);
});
test("hides installed or dismissed",()=>{
 expect(shouldShowInstallHint({userAgent:"iPhone",standalone:true},browser,storage)).toBe(false);
 expect(shouldShowInstallHint({userAgent:"Android"},{matchMedia:()=>({matches:true})},storage)).toBe(false);
 expect(shouldShowInstallHint({userAgent:"iPhone"},browser,{getItem:()=>String(Date.now()+86400000)})).toBe(false);
});
test("Android button invokes native install prompt",async()=>{
 const ua=jest.spyOn(window.navigator,"userAgent","get").mockReturnValue("Android");
 jest.useFakeTimers();
 try{
 const event=new Event("beforeinstallprompt",{cancelable:true});
 event.prompt=jest.fn(async()=>{});event.userChoice=Promise.resolve({outcome:"accepted"});
 render(<IOSInstallHint/>);
 act(()=>{window.dispatchEvent(event);jest.advanceTimersByTime(1000);});
 await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Install App"}));});
 expect(event.prompt).toHaveBeenCalledTimes(1);
 expect(screen.queryByRole("button",{name:"Install App"})).toBeNull();
 }finally{ua.mockRestore();jest.useRealTimers();}
});
test("iOS button opens manual steps",()=>{
 const ua=jest.spyOn(window.navigator,"userAgent","get").mockReturnValue("iPhone");jest.useFakeTimers();
 try{render(<IOSInstallHint/>);act(()=>jest.advanceTimersByTime(1000));fireEvent.click(screen.getByRole("button",{name:"Add to Home Screen"}));expect(screen.getByText("Tap Share (square with up arrow).")).toBeTruthy();}
 finally{ua.mockRestore();jest.useRealTimers();}
});

test("iOS invokes native share and retains manual instructions",async()=>{
 const ua=jest.spyOn(window.navigator,"userAgent","get").mockReturnValue("iPhone");
 const original=Object.getOwnPropertyDescriptor(navigator,"share");
 const share=jest.fn(async()=>{});Object.defineProperty(navigator,"share",{configurable:true,value:share});jest.useFakeTimers();
 try{render(<IOSInstallHint/>);act(()=>jest.advanceTimersByTime(1000));await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Add to Home Screen"}));});expect(share).toHaveBeenCalledWith({url:window.location.origin+"/"});expect(screen.getByText("Tap Share (square with up arrow).")).toBeTruthy();}
 finally{if(original)Object.defineProperty(navigator,"share",original);else delete navigator.share;ua.mockRestore();jest.useRealTimers();}
});

test("shows again after exactly 24 hours",()=>{
 const now=jest.spyOn(Date,"now").mockReturnValue(100000000);
 const saved={getItem:()=>String(100000000+86400000)};
 try{expect(shouldShowInstallHint({userAgent:"iPhone"},browser,saved)).toBe(false);now.mockReturnValue(100000000+86400000-1);expect(shouldShowInstallHint({userAgent:"Android"},browser,saved)).toBe(false);now.mockReturnValue(100000000+86400000);expect(shouldShowInstallHint({userAgent:"iPhone"},browser,saved)).toBe(true);}finally{now.mockRestore();}
});
