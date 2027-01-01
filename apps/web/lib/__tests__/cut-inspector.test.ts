import { it, expect } from 'vitest'
import { inspectCut } from '../cut-inspector'

function fixture() {
  return {
    asset:'a',version:'v',cut:{id:'c',asset_id:'a',version_id:'v',current:true},
    source:{fps:24,startFrames:0},
    sheet:{version_id:'v',rows:[{start:2,end:5,characters:['Kim'],description:'Camera pans',script_key:'k'}]},
    script:{scenes:[{key:'k',blocks:[{text:'Door opens'}]}]},
    transcript:{status:'ready',segments:[{start:0,end:2,text:'before'},{start:2,end:4,text:'Hello'}]},
    adr:{cut:{id:'c',asset_id:'a',version_id:'v'},lines:[
      {id:'1',actor:'',status:'open',line:'In',t_in:2,t_out:3},{id:'2',actor:'',status:'open',line:'Out',t_in:5,t_out:6},
      {id:'3',status:'omit',t_in:3,t_out:4}]},
    vfx:{import:{version_id:'v',fps:24,start_frame:0},shots:[
      {key:'v1',record_in:48,record_out:72,hidden:true},{key:'v2',record_in:48,record_out:72,shot_id:'Shot 2',vendor:'',status:'Review'}]},
  } as unknown as Parameters<typeof inspectCut>[0]
}

it('separates script from continuity and excludes hidden items and touching boundaries',()=>{
  const {scenes:[scene]}=inspectCut(fixture())
  expect(scene.action).toBe('Door opens')
  expect(scene.row.description).toBe('Camera pans')
  expect(scene.dialogue).toEqual(['Hello'])
  expect(scene.linked.map(i=>i.id)).toEqual(['v2','1'])
  expect(scene.index).toContain('shot 2')
})
it('never borrows another version or an ambiguous script scene',()=>{
  const f=fixture()
  f.script!.scenes.push(f.script!.scenes[0])
  expect(inspectCut(f).scenes[0].action).toBeNull()
  expect(inspectCut({...f,version:'other'})).toMatchObject({items:[],scenes:[]})
  f.adr!.cut!.id='other'
  expect(inspectCut(f).unavailable).toContain('ADR')
})
