"""Big matrices -> 8 bits per column (what a phone's processor multiplies fastest), everything else -> half precision."""
import onnx,numpy as np,os,onnxslim
from onnx import helper as H,numpy_helper as nh
def small(src,dst,int8=True):
    m=onnxslim.slim(src); g=m.graph; I={t.name:t for t in g.initializer}; use={}
    for n in g.node:
        for i in n.input: use[i]=use.get(i,0)+1
    new=[]; add=[]; gone=set(); c=0
    for n in g.node:
        b=n.input[1] if len(n.input)>1 else None
        if n.op_type in('MatMul','Gemm') and int8 and b in I and len(I[b].dims)==2 and np.prod(I[b].dims)>5e4 and I[b].data_type==1:
            w=nh.to_array(I[b])
            if n.op_type=='Gemm': w=w.T; assert {a.name:a.i for a in n.attribute}.get('transB')==1
            s=np.maximum(abs(w).max(0)/127,1e-9).astype(np.float32); add+=[nh.from_array(np.clip(np.rint(w/s),-127,127).astype(np.int8),b+'_q'),nh.from_array(s,b+'_s'),nh.from_array(np.zeros(len(s),np.int8),b+'_z')]; gone.add(b)
            o=n.output[0]+'_m' if n.op_type=='Gemm' else n.output[0]; new.append(H.make_node('DynamicQuantizeMatMul',[n.input[0],b+'_q',b+'_s',b+'_z'],[o],domain='com.microsoft',name=n.name)); c+=1
            if n.op_type=='Gemm': new.append(H.make_node('Add',[o,n.input[2]],[n.output[0]],name=n.name+'_a'))
        else: new.append(n)
    pre=[]; keep=[]
    for t in g.initializer:
        if t.name in gone and use[t.name]==1: continue
        if t.data_type==1 and np.prod(t.dims or [1])>2000: a=nh.to_array(t); pre.append(H.make_node('Cast',[t.name+'_h'],[t.name],to=1,name=t.name+'_c')); t=nh.from_array(a.astype(np.float16),t.name+'_h')
        keep.append(t)
    del g.initializer[:]; g.initializer.extend(keep+add); del g.node[:]; g.node.extend(pre+new)
    if not any(o.domain=='com.microsoft' for o in m.opset_import): m.opset_import.append(H.make_opsetid('com.microsoft',1))
    d=os.path.basename(dst)+'_data'; [os.path.exists(f) and os.remove(f) for f in(dst,dst+'_data')]; onnx.save(m,dst,save_as_external_data=True,location=d,size_threshold=512); print(dst,c,'matrices',round((os.path.getsize(dst)+os.path.getsize(dst+'_data'))/1e6,1),'MB',flush=True)
if __name__=='__main__':
    small('sa/mel.onnx','sa/mel8.onnx',False); small('sa/voc.onnx','sa/voc8.onnx',False); small('sa/text.onnx','sa/text8.onnx',False); small('sa/step/step.onnx','sa/step8.onnx')
