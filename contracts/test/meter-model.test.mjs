import assert from 'node:assert/strict';
import test from 'node:test';

// Integer model of the cumulative on-chain accounting. exercises every atomic
// rounding boundary across different heartbeat partitions and token rates.
const shares=charge=>[charge/2n,charge*3n/10n,charge/5n];
test('50/30/20 settlement conserves every atomic unit under arbitrary heartbeat partitions',()=>{
  for (const rate of [1n,3n,101n,20_000n,2n**100n]){
    for(let duration=0;duration<=100;duration++){
      const charge=rate*BigInt(duration), deposit=rate*125n;
      for(const step of [1,2,5,7,10,100]){
        let previous=[0n,0n,0n],balance=[0n,0n,0n];
        for(let pos=0;pos<duration;pos+=step){
          const target=shares(rate*BigInt(Math.min(duration,pos+step)));
          for(let i=0;i<3;i++){const delta=target[i]-previous[i];assert.ok(delta>=0n);balance[i]+=delta;}
          previous=target;
        }
        const rounding=charge-balance.reduce((a,b)=>a+b,0n);assert.ok(rounding>=0n && rounding<=2n);
        balance[2]+=rounding;
        assert.deepEqual(balance,[charge/2n,charge*3n/10n,charge-charge/2n-charge*3n/10n]);
        assert.equal(balance.reduce((a,b)=>a+b,deposit-charge),deposit);
      }
    }
  }
});
