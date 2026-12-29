"""Shrink a graph for the phone: MatMul weights to 4/8 bit, every other weight to half precision (widened again when loaded)."""
import logging;logging.disable(20)
import sys,onnx,numpy as np
from onnx import numpy_helper as nh,TensorProto as TP,helper
src,dst,bits=sys.argv[1],sys.argv[2],int(sys.argv[3])
m=onnx.load(src)
if bits<32:
    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer,DefaultWeightOnlyQuantConfig
    dims={t.name:int(np.prod(t.dims or [1])) for t in m.graph.initializer}
    skip=[n.name for n in m.graph.node if n.op_type=='MatMul' and max([dims.get(i,0) for i in n.input])<5e5]
    q=MatMulNBitsQuantizer(m,nodes_to_exclude=skip,algo_config=DefaultWeightOnlyQuantConfig(block_size=32,is_symmetric=True,accuracy_level=4,bits=bits)); q.process(); m=q.model.model
g=m.graph; new=[]
for t in g.initializer:
    if t.data_type==TP.FLOAT and int(np.prod(t.dims or [1]))>4096 and not t.name.endswith(('_scales','_scale')):
        a=nh.to_array(t); n=t.name; h=np.clip(a,-65504,65504).astype(np.float16); t.CopyFrom(nh.from_array(h,n+'__h')); new.append(helper.make_node('Cast',[n+'__h'],[n],name=n+'__w',to=TP.FLOAT))
nodes=new+list(g.node); del g.node[:]; g.node.extend(nodes)
import os
for f in (dst,dst+'_data'):
    if os.path.exists(f): os.remove(f)
onnx.save(m,dst,save_as_external_data=True,all_tensors_to_one_file=True,location=os.path.basename(dst)+'_data',size_threshold=1024)
print(dst,round((os.path.getsize(dst)+os.path.getsize(dst+'_data'))/1e6),'MB',len(new),'half')
