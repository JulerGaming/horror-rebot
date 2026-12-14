// Five Notes | GPT-6.3 Astra. Original motion design and score.
'use strict';
const {createCanvas}=require('canvas'), fs=require('fs');
const W=1280,H=720,FPS=30,DUR=34,TAU=Math.PI*2, {sin,cos,pow,sqrt,exp,PI,abs,round,floor,min,max}=Math;
const clip=(x,top=1)=>min(top,max(0,x)), mix=(a,b,k)=>a+(b-a)*k, smooth=k=>k*k*(3-2*k), ease=(a,b,t)=>smooth(clip((t-a)/(b-a))), windowed=(t,a,b,c,d)=>ease(a,b,t)*ease(d,c,t), fract=x=>x-floor(x);
let seed=6141; function rnd(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296} 
const surface=(w=W,h=H)=>createCanvas(w,h).getContext('2d'), g=surface();
function glow(c,x,y,r,rgb,a){const q=c.createRadialGradient(x,y,0,x,y,r);for(const [p,m] of [[0,1],[.18,.64],[.52,.21],[1,0]])q.addColorStop(p,'rgba('+rgb+','+a*m+')');c.fillStyle=q;c.fillRect(x-r,y-r,r*2,r*2)}
function polygon(c,color,pts){c.fillStyle=color;c.beginPath();for(let [x,y] of pts)c.lineTo(x,y);c.closePath();c.fill()}
function gradient(c,h,colors){const f=c.createLinearGradient(0,0,0,h);colors.forEach((v,i)=>f.addColorStop(i/(colors.length-1),v));return f}
function title(str,y,size,a,color='#ffffff',weight=400,x=640){if(a<=0)return;g.save();g.globalAlpha=clip(a);g.fillStyle=color;g.textAlign='center';g.font=weight+' '+size+'px Segoe UI';g.fillText(str,x,y);g.restore()}
