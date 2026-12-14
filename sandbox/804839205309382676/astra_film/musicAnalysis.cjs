const fs=require('fs');const audio=fs.readFileSync('astra_film/score.wav');let songs=[];
for(let k=0;k<136;k++){let power=0,z=audio.length-34*176400+44100*k; const block=Array.from({length:2205},(_,j)=>{let a=audio.readInt16LE(z+16*j)/32768;power+=a*a;return a*Math.sin(Math.PI*j/2205)**2});const a=[];
for(let m=27;m<92;m++){let u=0,v=0,s=2*Math.cos(Math.PI*2*440*2**((m-69)/12)/11025);for(const q of block){let step=q+s*u-v;v=u;u=step}a.push([m,u*u+v*v-u*v*s])}
a.sort((x,y)=>y[1]-x[1]); songs.push(Math.round(10*Math.log10(power/2205))+':'+a.filter(([m],j)=>a.slice(0,j).every(([p])=>Math.abs(m-p)>1)).slice(0,4).map(p=>p[0]).join(',')); if(songs.length===4){console.log(k>>2,songs.join(' '));songs=[]}}
