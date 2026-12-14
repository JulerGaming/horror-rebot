// Five Notes | GPT-6.3 Astra. Original motion design and score.
'use strict';
const {createCanvas}=require('canvas'), fs=require('fs');
const W=1280,H=720,FPS=30,DUR=34,TAU=Math.PI*2, {sin,cos,pow,sqrt,exp,PI,abs,round,floor,min,max}=Math;
const clip=(x,top=1)=>min(top,max(0,x)), mix=(a,b,k)=>a+(b-a)*k, smooth=k=>k*k*(3-2*k), ease=(a,b,t)=>smooth(clip((t-a)/(b-a))), windowed=(t,a,b,c,d)=>ease(a,b,t)*ease(d,c,t), fract=x=>x-floor(x);
let seed=6141; function rnd(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296} 
const surface=(w=W,h=H)=>createCanvas(w,h).getContext('2d'), g=surface();
