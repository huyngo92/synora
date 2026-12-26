export function studioAssets():string{
 const studio=require('@synora-test/studio');
 const value=typeof studio.assetDir==='function'?studio.assetDir():studio.assetDir;
 if(typeof value!=='string')throw new Error('Studio package assets unavailable');
 return value;
}
