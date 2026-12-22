import math,random
W,H=1600,1200
def svg(name,defs,body): open(name+'.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}"><defs>{defs}</defs>{body}</svg>')
def lg(i,a,b,x2=0,y2=1): return f'<linearGradient id="{i}" x1="0" y1="0" x2="{x2}" y2="{y2}"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
def rg(i,a,o=1): return f'<radialGradient id="{i}"><stop offset="0" stop-color="{a}" stop-opacity="{o}"/><stop offset="1" stop-color="{a}" stop-opacity="0"/></radialGradient>'
def p(d,f,**k): return f'<path d="{d}" fill="{f}"'+''.join(f' {a.replace("_","-")}="{v}"' for a,v in k.items())+'/>'
def c(x,y,r,f,**k): return f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r:.1f}" fill="{f}"'+''.join(f' {a.replace("_","-")}="{v}"' for a,v in k.items())+'/>'
def e(x,y,rx,ry,f,**k): return f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{rx:.1f}" ry="{ry:.1f}" fill="{f}"'+''.join(f' {a.replace("_","-")}="{v}"' for a,v in k.items())+'/>'
def r(x,y,w,h,f,rx=0): return f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx}" fill="{f}"/>'
def crown(cx,cy,R,f,seed,n=16):
    random.seed(seed); o=''
    for i in range(n):
        a=i/n*math.tau; o+=c(cx+math.cos(a)*R*.72,cy+math.sin(a)*R*.55,R*random.uniform(.34,.5),f)
    return o+e(cx,cy,R*.85,R*.68,f)

# ---- supper at dusk
b=r(0,0,W,H,'url(#sky)')+e(1130,640,760,330,'url(#sun)')
random.seed(4)
b+=''.join(c(random.uniform(0,W),random.uniform(0,300),random.uniform(1.2,2.8),'#ffe9c9',opacity=round(random.uniform(.4,.9),2)) for _ in range(46))
b+=p('M0 640Q240 540 480 610T960 590T1600 560V900H0Z','#8a3f63')+p('M0 710Q300 620 620 690T1180 660T1600 690V950H0Z','#5f2b55')
b+=p('M0 780Q400 730 800 770T1600 750V1200H0Z','#2c1a3d')
# trees that frame the scene
b+=p('M1470 860Q1490 560 1450 330L1510 320Q1535 600 1550 860Z','#1c1030')+crown(1500,250,250,'#1c1030',2)+crown(1430,190,150,'#2a1742',5)
b+=p('M60 880Q80 600 50 360L105 355Q125 620 135 880Z','#1c1030')+crown(80,270,240,'#1c1030',3)+crown(150,210,140,'#2a1742',7)
# strings of lights
def lights(x1,y1,x2,y2,sag,n):
    o=f'<path d="M{x1} {y1}Q{(x1+x2)/2} {(y1+y2)/2+sag*2} {x2} {y2}" fill="none" stroke="#1c1030" stroke-width="4"/>'
    for i in range(1,n):
        t=i/n; x=(1-t)**2*x1+2*t*(1-t)*(x1+x2)/2+t*t*x2; y=(1-t)**2*y1+2*t*(1-t)*((y1+y2)/2+sag*2)+t*t*y2
        o+=c(x,y+16,54,'url(#glow)')+r(x-4,y,8,9,'#1c1030')+e(x,y+19,10,13,'#ffd873')+e(x-3,y+15,3.5,5,'#fff6d8')
    return o
b+=lights(120,330,1470,300,120,15)+lights(170,250,1430,220,70,13)
# the table, running toward us on the right
b+=p('M900 770L1130 770L1560 1200L560 1200Z','#150b26',opacity='.55')
b+=p('M915 742L1105 742L1470 1130L640 1130Z','url(#cloth)')+p('M640 1130L1470 1130L1470 1200L640 1200Z','#c98f86')+p('M985 742L1035 742L1150 1200L960 1200Z','#e4574f')
def bench(side):
    s=1 if side else -1; f='#4a2338'
    return p('M1160 800L1205 800L1600 1130L1600 1190L1530 1190Z' if side else 'M860 800L815 800L440 1190L540 1190Z',f)+p('M1160 800L1205 800L1600 1130L1575 1130Z' if side else 'M860 800L815 800L440 1190L462 1190Z','#6d3548')
b=b.replace('<path d="M915 742',bench(0)+bench(1)+'<path d="M915 742',1)
for t in (.06,.24,.5,.84):
    y=742+388*t; L=915-275*t; R=1105+365*t; s=.32+.95*t
    for x in (L+62*s,R-62*s): b+=e(x,y+6*s,52*s,21*s,'#a86a70')+e(x,y,52*s,21*s,'#fff7ea')+e(x,y,33*s,13*s,'#ecd3c4')
for t in (.02,.15,.36,.66):
    y=742+388*t; s=.34+.95*t; x=1010+45*t
    b+=e(x,y-54*s,150*s,120*s,'url(#glow)')+r(x-9*s,y-60*s,18*s,62*s,'#fff2d4',3)+p(f'M{x} {y-104*s}Q{x+15*s} {y-76*s} {x} {y-62*s}Q{x-15*s} {y-76*s} {x} {y-104*s}Z','#ffd259')+e(x,y+3*s,26*s,9*s,'#8d3a3c')
x,y=1070,1085
b+=e(x,y+34,120,26,'#a53f3d')+p(f'M{x-118} {y-22}Q{x-90} {y+44} {x} {y+44}T{x+118} {y-22}Z','#2f6f79')+p(f'M{x+30} {y-22}L{x+118} {y-22}Q{x+90} {y+44} {x} {y+44}Q{x+50} {y+20} {x+30} {y-22}Z','#1f525c')+e(x,y-22,118,24,'#1f525c')
for dx,dy,q,f in((-62,-34,33,'#e4574f'),(0,-46,38,'#ffb03b'),(60,-34,33,'#d4453f'),(-28,-26,27,'#ffc75f'),(30,-24,28,'#ef7a46')): b+=c(x+dx,y+dy,q,f)+c(x+dx-q*.3,y+dy-q*.35,q*.25,'#fff',opacity='.35')
svg('supper',lg('sky','#2a1846','#f08a5b')+rg('sun','#ffd08a',.95)+rg('glow','#ffc94d',.55)+lg('cloth','#f3d7c5','#fdeedd'),b)

# ---- planting day
b=r(0,0,W,H,'url(#sky)')+c(1120,330,240,'url(#halo)')+c(1120,330,92,'#fff3b8')
b+=p('M0 560Q260 420 560 520T1100 470T1600 540V900H0Z','#a9d3a0')+p('M0 650Q340 520 720 630T1600 590V1000H0Z','#79b87a')
random.seed(9)
for i in range(17):
    x=40+i*95+random.uniform(-20,20); y=610+22*math.sin(i*.8); h=random.uniform(50,92); b+=r(x-4,y-8,8,36,'#4c6b3e')+e(x,y-h*.55,h*.42,h*.62,random.choice(['#3f8f56','#2f7d4c','#58a35f']))+e(x-h*.12,y-h*.7,h*.2,h*.36,'#8ecb7e',opacity='.55')
b+=p('M0 760Q500 660 1000 740T1600 710V1200H0Z','#4c9a57')+p('M0 860Q520 760 1050 850T1600 830V1200H0Z','url(#soil)')
for k,y in enumerate((905,985,1085)): b+=f'<path d="M-20 {y}Q520 {y-85+k*8} 1050 {y-6}T1640 {y-20}" fill="none" stroke="#5b341f" stroke-width="{12+k*9}" opacity=".5"/>'
def sapling(x,y,s,lean=0):
    o=e(x+34*s,y+5*s,84*s,15*s,'#4a2917',opacity='.55')+e(x,y,62*s,17*s,'#8a5534')+e(x-14*s,y-5*s,34*s,8*s,'#a86c45')
    o+=r(x+20*s,y-205*s,9*s,205*s,'#d9b27c')+f'<path d="M{x} {y}Q{x+lean} {y-120*s} {x+lean*1.4} {y-245*s}" fill="none" stroke="#6b4a2b" stroke-width="{9*s}" stroke-linecap="round"/>'+f'<path d="M{x-6*s} {y-128*s}L{x+30*s} {y-134*s}" stroke="#e4572e" stroke-width="{8*s}"/>'
    for i,(dy,side,l) in enumerate(((95,-1,.8),(120,1,.9),(150,-1,1),(178,1,1.05),(205,-1,1),(228,1,.9),(250,-1,.7),(258,1,.6))):
        X=x+lean*dy/200; Y=y-dy*s; q=70*s*l; f='#2f8f4e' if i%2 else '#4bb062'
        o+=p(f'M{X} {Y}Q{X+side*q*.4} {Y-q*.75} {X+side*q*1.15} {Y-q*.55}Q{X+side*q*.85} {Y+q*.12} {X} {Y}Z',f)+f'<path d="M{X} {Y}Q{X+side*q*.5} {Y-q*.28} {X+side*q*.98} {Y-q*.46}" fill="none" stroke="#c9ecb0" stroke-width="{3*s}" opacity=".7"/>'
    return o
for x,y,s in((250,880,.55),(560,850,.5),(850,868,.55),(1180,872,.58),(1450,858,.52)): b+=sapling(x,y,s,4)
b+=sapling(800,1085,1.55,10)
# watering can
x,y=1190,1010
b+=e(x+30,y+112,215,24,'#4a2917',opacity='.6')+f'<path d="M{x+105} {y-20}Q{x+235} {y-40} {x+205} {y+58}Q{x+190} {y+100} {x+112} {y+85}" fill="none" stroke="#d99a10" stroke-width="22"/>'+f'<path d="M{x-90} {y-65}Q{x} {y-190} {x+90} {y-65}" fill="none" stroke="#d99a10" stroke-width="20"/>'
b+=p(f'M{x-100} {y+30}L{x-245} {y-95}L{x-215} {y-122}L{x-98} {y-30}Z','#f0b323')+p(f'M{x-262} {y-72}L{x-200} {y-146}L{x-184} {y-132}L{x-246} {y-58}Z','#d99a10')
b+=p(f'M{x-108} {y-65}L{x+108} {y-65}L{x+125} {y+110}L{x-125} {y+110}Z','#ffc531')+p(f'M{x+40} {y-65}L{x+108} {y-65}L{x+125} {y+110}L{x+50} {y+110}Z','#e2a118')+e(x,y-65,108,22,'#b97a0b')+p(f'M{x-88} {y-30}L{x-66} {y-30}L{x-74} {y+88}L{x-102} {y+88}Z','#ffe08a')
# spade
b+='<g transform="rotate(14 420 1010)">'+r(409,680,22,300,'#d9a066',10)+r(424,680,7,300,'#b47d48')+r(368,652,104,30,'#e4572e',14)+p('M352 962H488V1062Q470 1140 420 1160Q370 1140 352 1062Z','#b9c4c9')+p('M420 962H488V1062Q470 1140 420 1160Z','#8d9aa1')+'</g>'
b+=p('M300 1120Q420 1060 560 1120Q600 1160 600 1200H260Q262 1150 300 1120Z','#7a4a2c')
svg('planting',lg('sky','#bfe6ee','#fdf3c9')+rg('halo','#fff3b8',.8)+lg('soil','#8a5534','#6b3f26'),b)

# ---- pottery shelf
b=r(0,0,W,H,'#e8b04a')+p('M0 0H1600V1200H1180L560 0Z','#f0c063')+p('M860 0H1180L1600 760V1200H1500Z','#f6cf7d')
def pot(x,base,prof,col,sh,hi,neck,inner,band=None):
    # prof: (half width, height from the base) pairs, bottom to top, smoothed
    pts=[(w,base-h) for w,h in prof]
    def side(s):
        q=pts if s>0 else pts[::-1]; d=''
        for i in range(1,len(q)):
            (x0,y0),(x1,y1)=q[i-1],q[i]; m=(y0+y1)/2; d+=f'C{x+s*x0:.1f} {m:.1f} {x+s*x1:.1f} {m:.1f} {x+s*x1:.1f} {y1:.1f}'
        return d
    w0,y0=pts[0]; wt,yt=pts[-1]
    out=f'M{x+w0} {y0}{side(1)}L{x-wt} {yt}{side(-1)}Z'; i=f'k{x}{base}'
    o=p(f'M{x-w0} {base}L{x+w0} {base}L{x+w0+230} {base+34}L{x+w0+40} {base+34}Z','#5e2f22',opacity='.28')
    o+=f'<clipPath id="{i}"><path d="{out}"/></clipPath>'+p(out,col)+f'<g clip-path="url(#{i})">'
    if band: o+=''.join(r(x-300,base-h,600,t,f) for h,t,f in band)
    big=max(w for w,_ in prof); top=max(h for _,h in prof)
    o+=p(f'M{x+big*.28} {base-top-20}Q{x+big*.72} {base-top*.5} {x+big*.2} {base+10}H{x+big+40}V{base-top-20}Z',sh,opacity='.42')+e(x-big*.55,base-top*.52,big*.11,top*.26,hi,opacity='.55')+'</g>'
    return o+e(x,yt,wt,neck,inner)+f'<ellipse cx="{x}" cy="{yt}" rx="{wt}" ry="{neck}" fill="none" stroke="{hi}" stroke-width="5" opacity=".7"/>'
def shelf(y): return p(f'M0 {y+46}H1600V{y+118}Q800 {y+92} 0 {y+130}Z','#b9741f',opacity='.35')+r(0,y,W,34,'#a4532f')+r(0,y+34,W,20,'#74351f')
b+=shelf(520)
b+=pot(170,520,[(70,0),(112,90),(92,190),(40,250),(52,290)],'#2447b8','#0d1f6b','#9db4ff',12,'#122a7e')
b+=pot(430,520,[(86,0),(128,60),(138,130)],'#f7ede0','#b48f78','#fff',22,'#c9a78f',[(70,16,'#d2502f'),(44,8,'#d2502f')])
b+=pot(690,520,[(48,0),(82,70),(74,170),(26,290),(34,350)],'#d2502f','#7c2413','#ffb194',8,'#7c2413')
b+=pot(985,520,[(92,0),(140,100),(126,190),(84,230)],'#2f7f78','#0f4743','#a8ded4',16,'#13504b',[(150,12,'#f7ede0'),(120,12,'#f7ede0')])
b+=pot(1260,520,[(64,0),(94,60),(100,120)],'#f0dcc7','#a67f66','#fff',17,'#b99478')
b+=pot(1475,520,[(60,0),(100,110),(78,220),(44,260),(60,300)],'#2447b8','#0d1f6b','#9db4ff',13,'#122a7e',[(180,20,'#f7ede0'),(90,20,'#f7ede0')])
b+=shelf(1080)
b+=pot(240,1080,[(120,0),(190,150),(160,310),(84,380),(104,430)],'#d2502f','#7c2413','#ffb194',22,'#7c2413',[(250,26,'#f7ede0'),(206,12,'#f7ede0')])
stem=''.join(f'<path d="M{620+a*.1} 760Q{620+a*.4} 660 {620+a} {600-abs(a)*-.35:.0f}" fill="none" stroke="#3f6b3a" stroke-width="9"/>'+''.join(p(f'M{620+a*t} {760-(160-abs(a)*.35)*t}q{s*46} -46 {s*70} -10q-26 40 {-s*70} 10Z','#5c8f4a') for t,s in((.5,1),(.72,-1),(.95,1))) for a in(-120,-40,50,130))
b+=stem+pot(620,1080,[(90,0),(132,120),(112,230),(60,290),(72,330)],'#f7ede0','#b48f78','#fff',17,'#8f6b55')
b+=pot(970,1080,[(150,0),(206,90),(222,180)],'#2447b8','#0d1f6b','#9db4ff',36,'#122a7e',[(120,14,'#f7ede0'),(92,14,'#f7ede0')])
b+=pot(1360,1080,[(96,0),(166,140),(150,280),(56,400),(70,460)],'#2f7f78','#0f4743','#a8ded4',16,'#13504b')
svg('pottery','',b)

# ---- lakeside retreat
b=r(0,0,W,H,'url(#sky)')+c(980,420,300,'url(#halo)')+c(980,420,88,'#fff0d6')
b+=p('M0 560L190 380L330 480L560 250L760 470L930 360L1150 520L1330 330L1600 560V720H0Z','#a9b6d8')+p('M560 250L760 470L690 500L610 400L560 470L500 400Z','#fff',opacity='.75')+p('M1330 330L1450 432L1380 450L1330 410L1270 446L1240 428Z','#fff',opacity='.75')
b+=p('M0 640L240 500L470 610L720 480L1000 620L1290 500L1600 630V740H0Z','#6d84b8')
b+=r(0,700,W,500,'url(#lake)')+p('M880 700H1080L1180 1200H760Z','#fff0d6',opacity='.35')
random.seed(12)
for i in range(34):
    y=715+i*13; w=random.uniform(40,190)*(1+i/30); x=random.uniform(500,1500); b+=r(x-w/2,y,w,4+i*.12,'#fff',3).replace('/>',' opacity=".28"/>')
def pine(x,y,h,f,g):
    o=r(x-h*.025,y-h*.12,h*.05,h*.14,'#3a2a2f')
    for i in range(5):
        t=y-h*(.08+i*.18); w=h*(.27-i*.045); o+=p(f'M{x-w} {t}Q{x} {t-h*.05} {x+w} {t}L{x} {t-h*.32}Z',f)+p(f'M{x+w*.05} {t-h*.02}Q{x+w*.5} {t-h*.02} {x+w} {t}L{x} {t-h*.32}Z',g)
    return o
for i in range(15): b+=pine(20+i*55,712,random.uniform(80,150),'#3f6476','#2f4f63')
for i in range(8): b+=pine(1250+i*52,712,random.uniform(90,150),'#3f6476','#2f4f63')
b+=p('M0 800Q260 745 560 830Q640 860 560 900Q420 960 0 960Z','#2c4a4f')+p('M0 880Q300 860 580 872Q600 890 540 912Q420 960 0 965Z','#1f383f')
x,y=300,815
b+=r(x-130,y-120,260,130,'#b5533c')+r(x+40,y-120,90,130,'#8c3b2b')+p(f'M{x-165} {y-112}L{x-60} {y-222}H{x+80}L{x+168} {y-112}Z','#2f2a3a')+p(f'M{x+80} {y-222}L{x+168} {y-112}H{x+30}Z','#221e2c')+r(x+60,y-262,34,70,'#6b4a4a')
b+=c(x-62,y-56,95,'url(#glow)')+r(x-100,y-88,74,58,'#ffd98a')+r(x-66,y-88,6,58,'#8c3b2b')+r(x-100,y-62,74,6,'#8c3b2b')+r(x+2,y-78,52,88,'#5c2a24')+c(x+44,y-34,4,'#ffd98a')
b+=''.join(p(f'M{x+78+i*14} {y-275-i*48}q-34 -26 0 -50q30 -22 4 -46',"none",stroke='#fff',stroke_width=16-i*3,stroke_linecap='round',opacity=.35-i*.08) for i in range(3))
b+=pine(80,860,360,'#2b5a55','#1c423f')+pine(505,850,270,'#2b5a55','#1c423f')
b+=p('M470 868L560 862L880 1010L770 1030Z','#c08a5c')+p('M770 1030L880 1010V1030L770 1052Z','#8a5c38')+''.join(f'<path d="M{490+i*31} {875+i*16.5}L{578+i*32} {868+i*15.5}" stroke="#8a5c38" stroke-width="4"/>' for i in range(10))+r(772,1040,14,70,'#6b452a')+r(862,1022,14,70,'#6b452a')
x,y=1130,985
b+=e(x+10,y+50,240,18,'#22406b',opacity='.45')+p(f'M{x-230} {y-26}Q{x} {y+34} {x+230} {y-26}Q{x+190} {y+52} {x} {y+54}Q{x-190} {y+52} {x-230} {y-26}Z','#e8483f')+p(f'M{x-230} {y-26}Q{x} {y+34} {x+230} {y-26}Q{x} {y+8} {x-230} {y-26}Z','#8c2320')+p(f'M{x+20} {y+54}Q{x+190} {y+50} {x+230} {y-26}Q{x+150} {y+16} {x+60} {y+18}Z','#b9322c')+f'<path d="M{x-60} {y-70}L{x+130} {y+62}" stroke="#f3d9b0" stroke-width="11" stroke-linecap="round"/>'+e(x+136,y+68,34,12,'#f3d9b0',transform=f'rotate(35 {x+136} {y+68})')
svg('retreat',lg('sky','#7aa3e0','#ffd2bd')+rg('halo','#fff0d6',.8)+lg('lake','#9db6e0','#2f568f')+rg('glow','#ffd98a',.6),b)
