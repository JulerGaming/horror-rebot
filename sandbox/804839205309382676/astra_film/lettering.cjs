const v=require('fs').readFileSync('astra_film/cut-10fps.gray');
function mask(t,X,Y,w,h,T,dx=2,dy=2){let out=t+'s '+X+','+Y;for(let y=0;y<h;y+=dy){let row='';for(let x=0;x<w;x+=dx){let n=0;for(let j=0;j<dy;j++)for(let i=0;i<dx;i++)n+=v[t*230400+(Y+y+j)*640+X+x+i]>T;row+=' .+#@'[Math.round(4*n/dx/dy)]}out+=String.fromCharCode(10)+row}console.log(out)}
mask(20,216,250,210,20,105,2,1);mask(82,265,131,110,16,85,1,1);mask(120,192,155,256,36,130,2,2);mask(181,0,0,640,360,160,5,10);mask(210,0,0,640,360,155,5,10);mask(320,221,209,196,16,107,2,1);
