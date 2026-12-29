import { describe, expect, it } from 'vitest'
import { checkShot, musicChecks, reviewCsv, reviewSearchText, reviewRows, span } from '../cut-review'
import type { CutDiff } from '../cut-diff'
import type { VfxShot } from '../vfx'
import type { Cue } from '../cue-sheet'
import type { Delivery } from '../vfx-deliveries'
import { presentationLag } from '../twin-transport'

const old={rec_in:120,rec_out:144,clip:'=1,"x"'}
const diff={from:{start_frame:100,frame_offset:4,fps:24,version_id:'v1'},
  to:{start_frame:500,frame_offset:0,fps:25,version_id:'v2'},
  changes:[{kind:'removed',old,new:null,vfx:['FX'],music:[],at:500},
    {kind:'added',old:null,new:{...old,rec_in:550,rec_out:575},vfx:[],music:[],at:550}]} as unknown as CutDiff
describe('Review changes',()=>{
  it('indexes earlier dialogue and music only on the affected changes',()=>{
    const rows=reviewRows(diff,{before:[{start:1,end:2,text:'Quiet',speaker:'Pilot'}],after:[],
      oldMusic:[{record_in:130,record_out:160,source_name:'Opening'} as Cue]})
    expect(reviewSearchText(rows[0])).toContain('pilot quiet')
    expect(reviewSearchText(rows[0])).toContain('opening')
    expect(reviewSearchText(rows[1])).not.toContain('opening')
  })
  it('keeps a removed cue on the earlier cut, uses each cut’s timebase and excludes touching endpoints',()=>{
    const cue={record_in:130,record_out:160,source_name:'Opening'} as Cue
    const lines=[{start:1,end:2,text:'One'},{start:2,end:3,text:'Two'}]
    const rows=reviewRows(diff,{before:lines,after:lines,oldMusic:[cue],music:[cue]})
    expect(span(diff.from,diff.changes[0].old!)).toEqual([1,2])
    expect(rows[0]).toMatchObject({oldCues:[cue],cues:[],before:[lines[0]],dialogue:'Dialogue removed'})
    expect(rows[1]).toMatchObject({oldCues:[],after:[lines[1]],dialogue:'Dialogue added'})
    expect(reviewRows(diff,{before:lines})[0].dialogue).toBe('')
    expect(reviewCsv(rows.slice(0,1))).toContain('"\'=1,""x"""')
    expect(reviewCsv(rows.slice(0,1))).not.toContain('Dialogue added')
  })
  it('does not certify a manual offset carried across a same-length recut',()=>{
    const s={shot_id:'FX',record_in:550,record_out:575,handles:8,source:{recut:true,plates:1,pieces:2}} as VfxShot
    const d={shot_id:'FX',record_in:550,record_out:575,frames_exact:true,frames:41,in_cut:true,fps:25,
      alignment:{head:8,how:'manual'}} as Delivery
    const summary=reviewRows(diff,{shots:[s],deliveries:[d]})[1].vfx[0]
    expect(summary).toContain('Verify handles')
    expect(summary).toContain('Verify source limits')
    expect(summary).not.toContain('Available head')
    expect(checkShot(s,[s],[{...d,alignment:{...d.alignment!,how:'timecode',head:4}}],25)).toContain('Short handles')
  })

  it('never presents estimated or ambiguous delivery alignment as verified handle coverage',()=>{
    const s={shot_id:'FX',record_in:10,record_out:30,handles:6,status:'approved'} as VfxShot
    const d={shot_id:'FX',record_in:10,record_out:30,frames_exact:true,frames:29,in_cut:true,
      alignment:{head:6,how:'timecode'}} as Delivery
    expect(checkShot(s,[s],[d])).toContain('Short handles')
    expect(checkShot(s,[s],[{...d,fps:23.976}],24)).toContain('Short handles')
    expect(checkShot(s,[s],[{...d,fps:23.976}],24)).toContain('Check fractional rate against original cut')
    expect(checkShot(s,[s],[{...d,fps:24}],25)).toContain('Verify delivery frame rate')
    expect(checkShot(s,[s],[d,{...d}])).toContain('Verify delivery version')
    expect(checkShot(s,[s],[{...d,frames_exact:false}])).toContain('Verify handles')
    expect(checkShot(s,[s],[{...d,record_in:9}])).toContain('Verify handles')
    expect(checkShot(s,[s],[{...d,frames:25}])).toContain('Delivery does not cover cut')
    expect(checkShot(s,[s,{...s}],[])).toContain('Repeated ID · check reuse')
    expect(musicChecks({} as Cue,2)).toContain('2 uses')
  })
  it('discards stale presentations and rejects clock outliers',()=>{
    const initial=presentationLag(null,20,1)
    expect(presentationLag(initial,62,0)).toEqual({count:2,at:62,frames:0.8})
    expect(presentationLag(initial,300,0)?.count).toBe(1)
    expect(presentationLag(initial,62,3)).toBeNull()
  })
})
