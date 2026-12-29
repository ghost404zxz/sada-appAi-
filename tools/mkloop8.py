"""Put the whole 'predict one sound token, pick it, feed it back' loop inside the language model's own file,
so a browser does not copy the model's memory in and out for every token. The weights file is untouched."""
import onnx,numpy as np
from onnx import helper as H,numpy_helper as nh,TensorProto as TP
m=onnx.load('cb/lm8.onnx',load_external_data=False); g=m.graph
E=np.fromfile('sm/embed.bin',np.float16).reshape(-1,1024); a=2454+2050
past=[i.name for i in g.input if 'past' in i.name]; pres=[o.name for o in g.output if 'present' in o.name]
assert [p.replace('past_key_values','present') for p in past]==pres
init=list(g.initializer)
C=lambda n,v,t=np.int64: init.append(nh.from_array(np.array(v,t),n)) or n
for n,v in (('c0',[0]),('c1',[1]),('c2',[2]),('cm1',[-1]),('sc0',0),('stop_id',6562),('big',[1<<40])): C(n,v)
C('f0',0,np.float32); C('ninf',-1e9,np.float32);
init+= [nh.from_array(E[a:a+8194].copy(),'SEh'),nh.from_array(E[a+8194:a+8194+4100].copy(),'SPh')]
N=H.make_node; I=lambda n,t,s:H.make_tensor_value_info(n,t,s)
pre=[N('Shape',['inputs_embeds'],['xs']),N('Shape',[past[0]],['ps']),N('Gather',['xs','c0'],['nb']),N('Gather',['xs','c1'],['cl']),N('Gather',['ps','c2'],['pl']),N('Add',['cl','pl'],['tl']),
     N('Concat',['nb','tl'],['ms'],axis=0),N('ConstantOfShape',['ms'],['attention_mask'],value=H.make_tensor('o',TP.INT64,[1],[1]))]
post=[N('Slice',['logits','cm1','big','c1'],['ll']),N('Squeeze',['ll','c1'],['l2']),            # (n, 8194): row 0 with the text, last row without it
      N('Gather',['l2','sc0'],['lc'],axis=0),N('Gather',['l2','cm1'],['lu_'],axis=0),N('Squeeze',['lu_','c0'],['lu']),
      N('Sub',['lc','lu'],['d']),N('Mul',['d','cfg'],['dg']),N('Add',['lc','dg'],['l3']),
      N('Mul',['l3','rep'],['neg']),N('Div',['l3','rep'],['pos_']),N('Greater',['l3','f0'],['gt']),N('Where',['gt','pos_','neg'],['pen']),N('Where',['seen_in','pen','l3'],['l4']),
      N('Div',['l4','temp'],['l5']),N('ReduceMax',['l5'],['mx'],keepdims=0),N('Add',['mx','logminp'],['th']),N('Less',['l5','th'],['low']),N('Where',['low','ninf','l5'],['l6']),
      N('Gather',['noise','it'],['nz'],axis=0),N('Add',['l6','nz'],['l7']),N('ArgMax',['l7'],['tok'],axis=0,keepdims=1),
      N('Equal',['tok','stop_id'],['st_']),N('Squeeze',['st_','c0'],['st']),N('Not',['st'],['cond_out']),
      N('Unsqueeze',['tok','c0'],['tk2']),N('Equal',['ids','tok'],['hit']),N('Or',['seen_in','hit'],['seen_out']),
      N('Add',['pos_in','c1'],['pos_out']),N('Gather',['SEh','tok'],['se'],axis=0),N('Gather',['SPh','pos_out'],['sp'],axis=0),N('Cast',['se'],['sef'],to=1),N('Cast',['sp'],['spf'],to=1),N('Add',['sef','spf'],['e1']),
      N('Unsqueeze',['e1','c0'],['e2']),N('Concat',['nb','c1','c1'],['rs'],axis=0),N('Expand',['e2','rs'],['x_out']),N('Identity',['tok'],['tok_out'])]
kt=lambda n:I(n,TP.FLOAT,[None,16,None,64])
body=H.make_graph(pre+list(g.node)+post,'step',
  [I('it',TP.INT64,[]),I('cond_in',TP.BOOL,[]),I('inputs_embeds',TP.FLOAT,[None,None,1024]),I('seen_in',TP.BOOL,[8194]),I('pos_in',TP.INT64,[1])]+[kt(p) for p in past],
  [I('cond_out',TP.BOOL,[]),I('x_out',TP.FLOAT,[None,None,1024]),I('seen_out',TP.BOOL,[8194]),I('pos_out',TP.INT64,[1])]+[kt(p) for p in pres]+[I('tok_out',TP.INT64,[1])])
C('ids',np.arange(8194)); C('true',True,np.bool_)
loop=N('Loop',['steps','true','x','seen','pos']+['in.'+p for p in past],['next_x','next_seen','next_pos']+['out.'+p for p in past]+['tokens'],body=body)
G=H.make_graph([loop],'speak_tokens',[I('steps',TP.INT64,[]),I('x',TP.FLOAT,['n','t',1024]),I('seen',TP.BOOL,[8194]),I('pos',TP.INT64,[1]),I('noise',TP.FLOAT,['k',8194]),I('temp',TP.FLOAT,[]),I('rep',TP.FLOAT,[]),I('cfg',TP.FLOAT,[]),I('logminp',TP.FLOAT,[])]+[I('in.'+p,TP.FLOAT,['n',16,'p',64]) for p in past],
  [I('next_x',TP.FLOAT,['n',None,1024]),I('next_seen',TP.BOOL,[8194]),I('next_pos',TP.INT64,[1])]+[I('out.'+p,TP.FLOAT,['n',16,None,64]) for p in past]+[I('tokens',TP.INT64,[None,1])],initializer=init)
M=H.make_model(G,opset_imports=m.opset_import,ir_version=m.ir_version); onnx.save(M,'cb/loop8.onnx'); import os; print(os.path.getsize('cb/loop8.onnx')/1e6,'MB')
