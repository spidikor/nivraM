import {regionImageData} from './image-region.mjs';
import {createSourceAppearance} from './source-appearance.mjs';

// These are visible ink bands on the white-composited review crop. A band
// may contain several glyphs. It carries no chemical identity or baseline.
export function observedInkBands(data,width,height){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>1000000||data.length!==4*width*height)throw new Error('Invalid review raster.');
  const bands=[];
  let band=null;
  for(let x=0;x<width;x++){
    let top=height,bottom=0;
    for(let y=0;y<height;y++){
      const i=4*(y*width+x);
      if(data[i+3]*(255-Math.min(data[i],data[i+1],data[i+2]))>255*16){top=Math.min(top,y);bottom=y+1;}
    }
    if(bottom){
      if(!band){band=[x,top,x+1,bottom];bands.push(band);}
      else{band[1]=Math.min(top,band[1]);band[2]=x+1;band[3]=Math.max(bottom,band[3]);}
    }else band=null;
  }
  return bands.map((bounds,i)=>({id:'observed-band-'+(i+1),role:'region',status:'observed',bounds,producer:'review-crop-column-bands-v1',dependencies:[]}));
}
export async function captureReviewedAppearance(project,receipt){
  const image=new Image();
  image.src=await regionImageData(receipt);
  await image.decode();
  const canvas=document.createElement('canvas');
  canvas.width=receipt.width;canvas.height=receipt.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0);
  const {x,y,width,height}=receipt.rect;
  const crop=[x,y,width,height];
  return createSourceAppearance(project,{
    sha256:receipt.sourceSha256,cropSha256:receipt.pngSha256,width:receipt.sourceWidth,height:receipt.sourceHeight,
    crop,frameId:'crop-'+receipt.sourceSha256.slice(0,24)+'-'+crop.join('-'),background:'unknown',
    method:'optical-review-column-bands',methodVersion:'1'
  },observedInkBands(ctx.getImageData(0,0,width,height).data,width,height));
}
