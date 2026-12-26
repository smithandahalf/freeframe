"""Offline pyannote kernel comparison only, with random weights, no pretrained pipeline."""
from pathlib import Path
from statistics import median
import os
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
from benchmark import check_denial

check_denial()
os.environ['PYTORCH_ENABLE_MPS_FALLBACK']='0'
import voices  # set offline and telemetry flags before importing pyannote
import torch
from pyannote.audio.core.task import Problem, Resolution, Specifications
from pyannote.audio.models.segmentation.PyanNet import PyanNet

if not torch.backends.mps.is_available():
    sys.exit('MPS not available')
torch.backends.mkldnn.enabled=False
torch.manual_seed(17)
model=PyanNet()
model.specifications=Specifications(problem=Problem.MONO_LABEL_CLASSIFICATION,
    resolution=Resolution.FRAME,duration=10.,classes=['a','b','c'],powerset_max_classes=2)
model.build()
model.eval()
with torch.inference_mode():
    for batch in (1,8):
        signal=torch.randn(batch,1,160000)*.05
        outputs=[]
        for device in ('cpu','mps'):
            model.to(device)
            x=signal.to(device)
            times=[]
            for i in range(7):
                start=time.perf_counter()
                output=model(x)
                if device=='mps':
                    torch.mps.synchronize()
                if i>=2:
                    times.append(time.perf_counter()-start)
            outputs.append(output.cpu())
            print('Untrained PyanNet, batch',batch,device,round(median(times)*1000,2),'ms')
        torch.testing.assert_close(*outputs,rtol=1e-3,atol=1e-4)
        print('Max absolute difference',float((outputs[0]-outputs[1]).abs().max()))
