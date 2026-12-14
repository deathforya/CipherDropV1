// QR Model 2 version 5-L, byte mode, mask 0, local-only. Maximum 106 UTF-8 bytes.
export function inviteQR(text) {
 const bytes=new TextEncoder().encode(text); if(bytes.length>106) throw new Error("Invite URL too long for QR.");
 const bits=[]; const push=(v,n)=>{for(let i=n-1;i>=0;i--)bits.push((v>>>i)&1);};
 push(4,4);push(bytes.length,8);for(const b of bytes)push(b,8);
 push(0,Math.min(4,864-bits.length));while(bits.length%8)bits.push(0);
 const data=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((a,b)=>a*2+b,0));
 for(let i=0;data.length<108;i++)data.push(i%2?17:236);
 const mul=(a,b)=>{let c=0;while(b){if(b&1)c^=a;b>>>=1;a<<=1;if(a&256)a^=285;}return c;};
 let poly=[1], root=1;for(let i=0;i<26;i++){const next=Array(poly.length+1).fill(0);for(let j=0;j<poly.length;j++){next[j]^=poly[j];next[j+1]^=mul(poly[j],root);}poly=next;root=mul(root,2);}
 const rem=Array(26).fill(0);for(const b of data){const f=b^rem.shift();rem.push(0);for(let j=0;j<26;j++)rem[j]^=mul(poly[j+1],f);}
 const stream=[...data,...rem].flatMap(v=>Array.from({length:8},(_,i)=>(v>>>(7-i))&1));
 const n=37,m=Array.from({length:n},()=>Array(n).fill(null));const put=(x,y,v)=>{if(x>=0&&y>=0&&x<n&&y<n)m[y][x]=v;};
 for(const [cx,cy] of [[3,3],[n-4,3],[3,n-4]])for(let y=-4;y<=4;y++)for(let x=-4;x<=4;x++){const d=Math.max(Math.abs(x),Math.abs(y));put(cx+x,cy+y,d!==2&&d!==4?1:0);}
 for(let j=8;j<n-8;j++){put(j,6,1-j%2);put(6,j,1-j%2);}
 for(let y=-2;y<=2;y++)for(let x=-2;x<=2;x++)put(30+x,30+y,Math.max(Math.abs(x),Math.abs(y))!==1?1:0);
 const format=0x77c4; const f=i=>(format>>>i)&1;
 for(let i=0;i<6;i++)put(8,i,f(i));put(8,7,f(6));put(8,8,f(7));put(7,8,f(8));for(let i=9;i<15;i++)put(14-i,8,f(i));
 for(let i=0;i<8;i++)put(n-1-i,8,f(i));for(let i=8;i<15;i++)put(8,n-15+i,f(i));put(8,n-8,1);
 let k=0,up=true;for(let x=n-1;x>=1;x-=2){if(x===6)x--;for(let j=0;j<n;j++){const y=up?n-1-j:j;for(let d=0;d<2;d++){const col=x-d;if(m[y][col]===null)m[y][col]=(stream[k++]||0)^((col+y)%2===0?1:0);}}up=!up;}
 return m;
}
