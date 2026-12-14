import {transferSample} from "./transferProgress";
test("never shows completion until verified",()=>{expect(transferSample(100,100,20)).toEqual({bytes:100,percent:99,speed:20,eta:0,verifying:true});expect(transferSample(99,100,20).percent).toBe(99);});
test("shared speed and ETA are calculated from confirmed bytes",()=>{expect(transferSample(40,100,20)).toEqual({bytes:40,percent:40,speed:20,eta:3,verifying:false});});
test("invalid speeds do not produce invalid ETAs",()=>{expect(transferSample(20,100,NaN).eta).toBe(0);});
