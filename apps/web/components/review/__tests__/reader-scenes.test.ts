import { it,expect } from 'vitest'
import { readerScenes } from '../script-actions'

const row=(id:string,key:string|null,start:number,end:number)=>({
  id,script_key:key,start,end,location:'Wrong',number:'',dn:'',int_ext:'',notes:'',
  characters:[],description:'',by:{},
})
const source={missing:0,placements:{},scenes:[
  {key:'office',n:1,heading:'INT. OFFICE',script:'draft',blocks:[],dialogue_start:2},
  {key:'train',n:2,heading:'INT. TRAIN',script:'draft',blocks:[],dialogue_start:20},
]}
it('keeps a cutaway from restarting a scene or replacing the spoken scene',()=>{
  const rows=[row('insert','train',0,1),row('a','office',1,10),row('filler',null,10,11),
    row('again','office',11,19),row('b','train',19,25)]
  const result=readerScenes(rows,source)
  expect(result.map(r=>[r.id,r.start,r.location])).toEqual([['a',1,'INT. OFFICE'],['b',19,'INT. TRAIN']])
  expect(result[0].end).toBe(19)
  expect(rows[1].end).toBe(10)
  expect(readerScenes(rows,undefined)).toBe(rows)
})
it('puts dialogue before conflicting clip order and preserves manual boundaries',()=>{
  const rows=[row('b','train',0,9),row('a','office',9,30)]
  const preview=readerScenes(rows,source)
  expect(preview.map(r=>[r.id,r.start,r.end])).toEqual([['a',2,20],['b',20,30]])
  const manual={...rows[1],by:{start:'you'}}
  expect(readerScenes([rows[0],manual],source)[0].start).toBe(9)
  expect(readerScenes(rows,{...source,placements:{'a/block':{hidden:true}}})).toEqual(preview)
})

it('rejects a borrowed silent insert that contradicts the neighbouring script dialogue',()=>{
  const data={...source,scenes:[...source.scenes,{key:'yard',n:3,heading:'EXT. YARD',script:'draft',blocks:[]}]}
  const rows=[row('a','office',0,5),row('insert','yard',5,12),row('b','train',12,24)]
  expect(readerScenes(rows,data).map(r=>r.id)).toEqual(['a','b'])
  expect(readerScenes([...rows,row('yard','yard',24,26)],data).map(r=>r.id)).toEqual(['a','b','yard'])
})
