"""Sound maker for the phone: matrix weights in 8 bits, the rest in half precision."""
import onnx,numpy as np,os
from onnx import helper as H,numpy_helper as nh
m=onnx.load('tb/opt.onnx'); g=m.graph; I={t.name:t for t in g.initializer}; use={}
for n in g.node:
    for i in n.input: use[i]=use.get(i,0)+1
opuse={}; nq=0
for n in g.node:
    for k,i in enumerate(n.input): opuse.setdefault(i,[]).append((n.op_type,k))
new=[]; done={}; add=[]; cnt=0
for n in g.node:
    b=n.input[1] if n.op_type=='MatMul' else None
    if b in I and len(I[b].dims)==2 and np.prod(I[b].dims)>=5e4 and I[b].data_type==1:
        if b not in done:
            w=nh.to_array(I[b]); s=np.maximum(abs(w).max(0)/127,1e-9).astype(np.float32); add+=[nh.from_array(np.clip(np.rint(w/s),-127,127).astype(np.int8),b+'_i8'),nh.from_array(s,b+'_i8s'),nh.from_array(np.zeros(len(s),np.int8),b+'_i8z')]; done[b]=0
        done[b]+=1; cnt+=1; new.append(H.make_node('DynamicQuantizeMatMul',[n.input[0],b+'_i8',b+'_i8s',b+'_i8z'],list(n.output),domain='com.microsoft',name=n.name))
    else: new.append(n)
gone={b for b,c in done.items() if c==use[b]}; pre=[]; keep=[]
for t in g.initializer:
    if t.name in gone: continue
    ops={o for o,i in opuse.get(t.name,[])}
    if t.data_type==1 and len(t.dims)>=3 and np.prod(t.dims)>1e5 and opuse.get(t.name) and all(o in('Conv','FusedConv') and i==1 for o,i in opuse[t.name]):
        n=t.name; a=nh.to_array(t); s=np.maximum(abs(a).reshape(len(a),-1).max(1)/127,1e-9).astype(np.float32); q=np.clip(np.rint(a/s.reshape(-1,*[1]*(a.ndim-1))),-127,127).astype(np.int8)
        keep+=[nh.from_array(q,n+'__q'),nh.from_array(s,n+'__qs')]; pre.append(H.make_node('DequantizeLinear',[n+'__q',n+'__qs'],[n],axis=0,name=n+'__w')); nq+=1; continue
    if t.data_type==1 and np.prod(t.dims or [1])>4096: n=t.name; a=nh.to_array(t); pre.append(H.make_node('Cast',[n+'__h'],[n],to=1,name=n+'__w')); t=nh.from_array(a.astype(np.float16),n+'__h')
    keep.append(t)
del g.initializer[:]; g.initializer.extend(keep+add); del g.node[:]; g.node.extend(pre+new)
if not any(o.domain=='com.microsoft' for o in m.opset_import): m.opset_import.append(H.make_opsetid('com.microsoft',1))
[os.path.exists(f) and os.remove(f) for f in ('sm/dec8.onnx','sm/dec8.onnx_data')]; onnx.save(m,'sm/dec8.onnx',save_as_external_data=True,location='dec8.onnx_data',size_threshold=1024); print(nq,'conv int8',cnt,'matmuls',len(pre),'half',os.path.getsize('sm/dec8.onnx_data')/1e6,'MB')
