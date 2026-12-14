import {shouldShowInstallHint} from "./IOSInstallHint";
const browser={matchMedia:()=>({matches:false})};
const storage={getItem:()=>null};
test("shows on iPhone and touch iPad only",()=>{
 expect(shouldShowInstallHint({userAgent:"iPhone"},browser,storage)).toBe(true);
 expect(shouldShowInstallHint({userAgent:"Macintosh",platform:"MacIntel",maxTouchPoints:5},browser,storage)).toBe(true);
 expect(shouldShowInstallHint({userAgent:"Android"},browser,storage)).toBe(false);
});
test("hides when installed or dismissed",()=>{
 expect(shouldShowInstallHint({userAgent:"iPhone",standalone:true},browser,storage)).toBe(false);
 expect(shouldShowInstallHint({userAgent:"iPhone"},{matchMedia:()=>({matches:true})},storage)).toBe(false);
 expect(shouldShowInstallHint({userAgent:"iPhone"},browser,{getItem:()=>"1"})).toBe(false);
});
