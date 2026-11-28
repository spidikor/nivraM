"""Independent authored test source: rectangular Arial I and minus at integral paint edges.

Uses Pillow's FreeType rasterizer at a 2048 px em, independently of the candidate's
outline reader. Skip transparently if the selected Arial revision has different
rectilinear glyphs. This fixture is synthetic and does not generalize to optical work.
"""
import hashlib
import json
from pathlib import Path
import sys
from PIL import Image, ImageDraw, ImageFont
from nivram.chemistry import import_structure
from nivram.drawing_font import system_arial


def generate(output, transparent=False, connected=False):
    output.mkdir(exist_ok=True, parents=True)
    font = Path(system_arial())
    font_id = 'Arial-Regular:' + hashlib.sha256(font.read_bytes()).hexdigest()
    face = ImageFont.truetype(str(font), 2048)
    crop = [13, 17, 640 if connected else 312, 852]
    canvas = Image.new('RGBA', (crop[2]+37, 900), (0,0,0,0) if transparent else 'white')
    pen = ImageDraw.Draw(canvas)
    observations = []
    labels = [('element','a0','I',1024,[102,70],'#143875')]
    if connected:
        labels.append(('element','a1','I',1024,[486,70],'#A23149'))
    else:
        labels.append(('charge','a0','\u2212',256,[161,36],'#A23149'))
    for role, atom, char, em_size, target, paint in labels:
        mask, offset = face.getmask2(char, mode='L', anchor='ls')
        coverage = Image.frombytes('L', mask.size, bytes(mask))
        left, top, right, bottom = coverage.getbbox()
        if coverage.crop((left, top, right, bottom)).getextrema() != (255,255):
            raise ValueError('This fixture requires two fully rectangular system glyphs.')
        factor = em_size / 2048
        w, h = (right-left)*factor, (bottom-top)*factor
        if not w.is_integer() or not h.is_integer():
            raise ValueError('This system font revision does not fit the authored pixel grid.')
        ox = target[0] - (left+offset[0])*factor
        baseline = target[1] - (top+offset[1])*factor
        x, y = target
        bounds = [x,y,x+int(w),y+int(h)]
        pen.rectangle([crop[0]+x, crop[1]+y, crop[0]+bounds[2]-1, crop[1]+bounds[3]-1], fill=paint)
        observations.append(dict(id=atom+'.'+role, role=role, atomId=atom, bounds=bounds,
            origin=[ox, baseline], baseline=baseline, paint=paint, fontId=font_id,
            emSize=em_size, producer='Authored iodide rectilinear FreeType control/1',
            dependencies=['atom:'+atom], status='bound'))
    if connected:
        left,right = observations[0]['bounds'][2],observations[1]['bounds'][0]
        pen.rectangle([crop[0]+left,crop[1]+426,crop[0]+right-1,crop[1]+429],fill='#0B402C')
        observations.append(dict(id='link',role='bond',bondId='b0',bounds=[left,426,right,430],
            segment=[left,428,right,428],strokeWidth=4,lineCap='butt',paint='#0B402C',
            producer='Authored iodine single bond/1',dependencies=['atom:a0','atom:a1','bond:b0'],status='bound'))
    image_path = output/'original.png'
    canvas.save(image_path)
    graph = import_structure('[I][I]' if connected else '[I-]')
    style = dict(bondWidth=4.2,labelSize=36,bondSpacing=0.14,labelPadding=0.04,
                 color=True,hashBondStyle='engine',skeletalCarbons=True)
    basis = dict(graph=graph,style=style)
    def write(name,value):
        (output/name).write_text(json.dumps(value,indent=2)+'\n',encoding='utf-8')
    source = dict(sha256=hashlib.sha256(image_path.read_bytes()).hexdigest(),width=canvas.width,height=canvas.height,
        crop=crop,frameId='original-oriented-px', background='transparent' if transparent else 'opaque-white',
        method='authored-rectilinear-original-pixels',methodVersion='1')
    write('evidence.json',{'schema':'nivram-source-evidence/1','source':source,'basis':basis,'observations':observations})
    write('canonical.nivram',{'schema':'nivram/1',**basis})
    write('appearance.nivram',{'schema':'nivram/2',**basis,'sourceAppearance':{
        'version':1,'revision':0,'source':source,'basis':basis,'observations':observations,'stale':[]}})
    canvas.crop((crop[0],crop[1],crop[0]+crop[2],crop[1]+crop[3])).save(output/'original-crop.png')


if __name__=='__main__':
    target=Path(sys.argv[1])
    generate(target/'opaque')
    generate(target/'transparent',True)
    generate(target/'connected',connected=True)
