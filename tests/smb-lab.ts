import assert from 'node:assert/strict'
import {connect} from '../src/channels'
import {hash,Contention} from '../src/dav'
import type {Config} from '../src/main'
import {randomBytes} from 'node:crypto'
async function test(){
 const url=process.argv[2]
 if(!/\/ink-test-[0-9a-f]{32}$/.test(url))throw Error('test only')
 const make=()=>connect({channel:'folder',url} as Config,'',process.cwd())
 const a=make(),b=make(),c=make()
 await a.test()
 console.log('SMB probe passed')
 const {index}=await a.read(false)
 const data=randomBytes(1024*1024+19)
 await a.put(data)
 index.versions.push({path:'中文.bin',hash:hash(data),time:1,bytes:data.length})
 await a.commit(index,'')
 const clients=[a,b,c]
 const reads=await Promise.all(clients.map(async d=>{assert.deepEqual(await d.get(hash(data)),data);return d.read(true)}))
 const outcomes=await Promise.allSettled(clients.map((d,i)=>d.commit({id:index.id,versions:[...index.versions,{path:i+'.bin',time:i+1,hash:hash(data)}]},reads[i].tag)))
 assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1)
 for(const o of outcomes)if(o.status==='rejected')assert(o.reason instanceof Contention)
 assert.equal((await make().audit()).versions.length,2)
 console.log('SMB three clients identical bytes, one concurrent commit, fresh audit passed')
}
test().catch(e=>{console.error(String(e));process.exitCode=1})
