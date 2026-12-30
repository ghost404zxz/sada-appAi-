"""Sound -> spectrum and spectrum -> sound as plain convolutions, so the browser needs no FFT of its own."""
import os,numpy as np,torch,torch.nn as nn,torch.nn.functional as F,sys,torchaudio,warnings; warnings.filterwarnings('ignore')
sys.path.insert(0,os.environ.get('SADA','..'))
from f5_tts.infer.utils_infer import load_vocoder; from f5_tts.model.modules import get_vocos_mel_spectrogram as gm
V=load_vocoder('vocos',is_local=True,local_path=os.environ.get('SADA','..')+'/models/vocos',device='cpu').eval(); N=1024; W=torch.hann_window(N); n=torch.arange(N).float(); f=torch.arange(513).float()[:,None]
_a=2*np.pi*((torch.arange(513)[:,None]*torch.arange(N))%N).double()/N; C,S=torch.cos(_a).float(),-torch.sin(_a).float()
class Mel(nn.Module):
    def __init__(s): super().__init__(); s.register_buffer('b',(torch.cat([C,S])*W)[:,None]); s.register_buffer('fb',torchaudio.transforms.MelSpectrogram(sample_rate=24000,n_fft=N,hop_length=256,n_mels=100,norm=None).mel_scale.fb.T[None])
    def forward(s,a):
        z=F.conv1d(F.pad(a[:,None],(512,512),mode='reflect'),s.b,stride=256); r,i=z[:,:513],z[:,513:]; return (s.fb@torch.sqrt(r*r+i*i+1e-14)).clamp(min=1e-5).log().permute(0,2,1)
class Voc(nn.Module):
    def __init__(s):
        super().__init__(); s.b=V.backbone; s.o=V.head.out; k=torch.ones(513,1)*2; k[0]=k[-1]=1; s.register_buffer('k',(torch.cat([C*k,S*k])*W/N)[:,None]); s.register_buffer('w',(W*W)[None,None])
    def forward(s,m):
        h=s.o(s.b(m.permute(0,2,1))).permute(0,2,1); g=torch.exp(h[:,:513]).clip(max=100.); p=h[:,513:]; y=F.conv_transpose1d(torch.cat([g*torch.cos(p),g*torch.sin(p)],1),s.k,stride=256)
        e=F.conv_transpose1d(torch.ones_like(m[:,:,:1]).permute(0,2,1),s.w,stride=256); return (y/e.clamp(min=1e-8))[:,0,512:-512]
if __name__=='__main__':
    import soundfile as sf
    a=torch.from_numpy(sf.read('../voices/t-najdi/ref.wav',dtype='float32')[0])[None]; me,vo=Mel().eval(),Voc().eval()
    with torch.no_grad(): m=me(a); r=gm(a).permute(0,2,1); y=vo(m); q=V.decode(r.permute(0,2,1)); print('spectrum differs',float((m-r).abs().max()),'sound differs',float((y-q)[:, :min(y.shape[1],q.shape[1])].abs().max()),y.shape,q.shape)
    torch.onnx.export(me,(a,),'sa/mel.onnx',input_names=['sound'],output_names=['mel'],dynamic_axes={'sound':{1:'n'},'mel':{1:'t'}},opset_version=17,dynamo=False)
    torch.onnx.export(vo,(m,),'sa/voc.onnx',input_names=['mel'],output_names=['sound'],dynamic_axes={'mel':{1:'t'},'sound':{1:'n'}},opset_version=17,dynamo=False)
