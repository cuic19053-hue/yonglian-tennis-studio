import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createStudioServer} from '../server.mjs'

test('开发入口可加载试算与交接脚本，打包入口不额外开放源文件',async()=>{
  for(const dev of [true,false]){
    const server=createStudioServer({dev})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    try {
      const base='http://127.0.0.1:'+server.address().port
      for(const file of ['yl-third.js','handoff.js','yl-other.js']){
        const response=await fetch(base+'/src/'+file)
        assert.equal(response.status,dev&&file!=='yl-other.js'?200:404,file)
        if(response.ok)assert.match(response.headers.get('content-type'),/javascript/)
        await response.body.cancel()
      }
    }finally{
      await new Promise(resolve=>server.close(resolve))
    }
  }
})
