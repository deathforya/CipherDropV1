// Both peers display the same receiver-confirmed sample; 100% is reserved for verified completion.
export function transferSample(bytes,total,speed=0) {
  const confirmed=Math.max(0,Math.min(total,bytes));
  const rate=Number.isFinite(speed)&&speed>0?speed:0;
  return {bytes:confirmed,percent:total>0?Math.min(99,Math.floor(confirmed/total*100)):0,speed:rate,eta:rate>0?(total-confirmed)/rate:0,verifying:confirmed===total};
}
