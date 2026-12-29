"""Download form of the language model: 4-bit blocks with half-precision scales. plan.json tells the phone how to widen it into lm8.onnx_data."""
import onnx,numpy as np,json
from onnx import numpy_helper as nh
src=onnx.load('cb/language_model_q4.onnx'); S={t.name:t for t in src.graph.initializer}
dst=onnx.load('cb/lm8.onnx',load_external_data=False); ext={t.name:{e.key:e.value for e in t.external_data} for t in dst.graph.initializer if t.external_data}
D8=np.memmap('cb/lm8.onnx_data',np.uint8,'r+'); plan=[]; out=open('sm/think.pack','wb'); at=0
def put(b):
    global at
    b=b.tobytes() if hasattr(b,'tobytes') else b; b+=b'\0'*(-len(b)%4); o=at; out.write(b); at+=len(b); return o
seen=set()
for n in src.graph.node:
    if n.op_type!='MatMulNBits': continue
    a={x.name:x.i for x in n.attribute}; K,N,B=a['K'],a['N'],a['block_size']; b=n.input[1]
    if b in seen: continue
    seen.add(b); q=nh.to_array(S[b]).reshape(N,-1); s=nh.to_array(S[n.input[2]]).reshape(N,-1).astype(np.float16)
    lo=(q&15).astype(np.int8)-8; hi=(q>>4).astype(np.int8)-8; w=np.stack([lo,hi],-1).reshape(N,-1,B)*s.astype(np.float32)[...,None]; w=w.reshape(N,-1)[:,:K]; sc=np.maximum(abs(w).max(1)/127,1e-9).astype(np.float32)
    W=np.clip(np.floor(w/sc[:,None]+.5),-127,127).astype(np.int8).T
    e,es=ext[b+'_i8'],ext.get(b+'_i8s'); o=int(e['offset']); D8[o:o+K*N]=W.reshape(-1).view(np.uint8); os_=int(es['offset']); D8[os_:os_+4*N]=sc.view(np.uint8)
    plan.append(['w',o,K,N,B,put(q),put(s),put(sc)]); plan.append(['c',os_,4*N,plan[-1][7]])
    if b+'_i8z' in ext: z=ext[b+'_i8z']; plan.append(['0',int(z['offset']),int(z['length'])])
have={p[1] for p in plan}
for k,e in ext.items():
    o,l=int(e['offset']),int(e['length'])
    if o not in have: plan.append(['c',o,l,put(D8[o:o+l])])
plan.sort(key=lambda p:p[1]); D8.flush(); json.dump({'size':len(D8),'plan':plan},open('sm/plan.json','w')); print(len(plan),at/1e6,'MB ->',len(D8)/1e6)
