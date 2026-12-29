"""4-bit blocks -> 8-bit columns, the kind a browser's processor multiplies quickly. The phone can do this same step after download."""
import onnx,numpy as np,os,sys
from onnx import helper as H,numpy_helper as nh
m=onnx.load('cb/language_model_q4.onnx'); g=m.graph; I={t.name:t for t in g.initializer}; new=[]; drop=set(); add=[]; err=[]
for n in g.node:
    if n.op_type!='MatMulNBits': new.append(n); continue
    a={x.name:x.i for x in n.attribute}; K,N_,B=a['K'],a['N'],a['block_size']; q=nh.to_array(I[n.input[1]]); s=nh.to_array(I[n.input[2]]).reshape(N_,-1); assert len([i for i in n.input if i])==3
    lo=(q&15).astype(np.int8)-8; hi=(q>>4).astype(np.int8)-8; w=np.stack([lo,hi],-1).reshape(N_,-1,B).astype(np.float32)*s[...,None]; w=w.reshape(N_,-1)[:,:K]
    sc=np.maximum(abs(w).max(1)/127,1e-9).astype(np.float32); W=np.clip(np.rint(w/sc[:,None]),-127,127).astype(np.int8); err.append(float(np.sqrt(((W*sc[:,None]-w)**2).sum()/(w**2).sum())))
    b=n.input[1]; drop|={b,n.input[2]}; add+= [nh.from_array(W.T.copy(),b+'_i8'),nh.from_array(sc,b+'_i8s'),nh.from_array(np.zeros(N_,np.int8),b+'_i8z')]
    new.append(H.make_node('DynamicQuantizeMatMul',[n.input[0],b+'_i8',b+'_i8s',b+'_i8z'],list(n.output),domain='com.microsoft',name=n.name))
keep=[t for t in g.initializer if t.name not in drop]; del g.initializer[:]; g.initializer.extend(keep+add); del g.node[:]; g.node.extend(new)
[os.path.exists(f) and os.remove(f) for f in ('cb/lm8.onnx','cb/lm8.onnx_data')]
onnx.save(m,'cb/lm8.onnx',save_as_external_data=True,location='lm8.onnx_data',size_threshold=1024); print('extra error',np.mean(err),max(err),os.path.getsize('cb/lm8.onnx_data')/1e6,'MB')
m=onnx.load('cb/language_model_q4.onnx',load_external_data=False)
for lv in (1,2):
    for n in m.graph.node:
        if n.op_type=='MatMulNBits':
            for x in n.attribute:
                if x.name=='accuracy_level': x.i=lv
    onnx.save(m,f'cb/acc{lv}.onnx')
