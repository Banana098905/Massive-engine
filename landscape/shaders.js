/* shaders.js — 景色デモ用のGLSL。MASSIVE ENGINE の Material.custom フック（本デモ用パッチ）に渡す。
   2026-12-30 改良: R1〜R12＋水改良の知見を独自シェーダへ移植。
   水=方向性細波＋斜面分散による反射ぼかし＋GGX太陽反射＋岸際フェード/泡＋浅瀬散乱＋波長別吸収。
   空=Rayleigh/Mie近似の散乱＋夕焼け帯＋反対側の地球影/ビーナスベルト＋日没後の星＋雲縁の光。
   霧=解析的な高度霧＋湖面の霧層＋前方散乱（単一の applyFog のみ。二重霧にしない）。
   同日後半: 木・岩・草を消し、地形だけを主役にした。地形=多段の法線細部（距離で帯域制限）＋
   草原/礫（スクリー）/地層のある岩/雪（斜度と方位）/濡れた岸の材質ブレンド＋
   ハイトマップへ焼いた凹凸の陰（AO）と夕日の山影。
   その後: 地形はそのままに、木と岩を前よりリアルにして戻した。木=針葉の房の
   アルファ切り抜き（縁のギザギザと隙間、距離で帯域制限）・枝の中心の陰・樹皮の縦割れ・
   逆光透過・風揺れ。岩=割れ目・地層・地衣類・苔・濡れ帯・窪みの陰。草は前景に最小限。
   u_tune: x=霧の量 y=水の細波 z,w=未使用（landscape.js の HUD スライダーと共有）。 */
(function (root) {
  'use strict';
  // ハイトマップ範囲（world→UV）。landscape.js と一致させる。
  const HM = { x0: -1600, z0: -2500, w: 3200, d: 2850, hmax: 800, wdepth: 16 };
  const F = n => (Number.isInteger(n) ? n + '.0' : String(n));

  const FCOMMON = `
#define HX0 ${F(HM.x0)}
#define HZ0 ${F(HM.z0)}
#define HW ${F(HM.w)}
#define HD ${F(HM.d)}
#define HMAXV ${F(HM.hmax)}
#define WDEPTH ${F(HM.wdepth)}
float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1.,0.)),f.x),mix(hash12(i+vec2(0.,1.)),hash12(i+vec2(1.,1.)),f.x),f.y); }
float fbm4(vec2 p){ float a=.5,s=0.; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+vec2(17.1,9.7); a*=.5; } return s; }
float fbm3(vec2 p){ float a=.5,s=0.; for(int i=0;i<3;i++){ s+=a*vn(p); p=p*2.03+vec2(17.1,9.7); a*=.5; } return s; }
float vn3(vec3 p){ return (vn(p.xz+p.y*1.7)+vn(p.yz*1.3+p.x*.9)+vn(p.xy*1.1+p.z*1.3))*.3333; }
vec2 hmUV(vec2 xz){ return (xz-vec2(HX0,HZ0))/vec2(HW,HD); }
float dayAmt(){ return smoothstep(-.07,.07,u_sunDir.y); }
// Henyey-Greenstein 位相関数（Mie前方散乱・霧の前方散乱に使う単一散乱近似）
float hgPhase(float mu,float g){ float g2=g*g; return (1.-g2)/pow(max(1.+g2-2.*g*mu,1e-4),1.5); }

vec3 skyGrad(vec3 d){
  float sy=u_sunDir.y; float day=smoothstep(-.25,.12,sy);
  float tw=smoothstep(-.3,.1,sy);
  float h=clamp(d.y,0.,1.);
  vec2 hd=normalize(d.xz+vec2(1e-4)); vec2 sd=normalize(u_sunDir.xz);
  float az=max(dot(hd,sd),0.);
  float mu=dot(d,u_sunDir);
  // 太陽高度で色が変わる大気: 低いほど透過光は赤く、天頂は深い青に沈む
  float lowSun=pow(clamp(1.-max(sy,0.)*4.5,0.,1.),1.6);
  vec3 zen=mix(vec3(.008,.016,.055),vec3(.070,.155,.35),day);
  zen=mix(zen,vec3(.10,.13,.32),lowSun*day*.55);
  vec3 mid=mix(vec3(.040,.058,.14),vec3(.28,.42,.60),day);
  vec3 hor=mix(vec3(.085,.085,.185),vec3(.60,.62,.71),day);
  vec3 col=mix(hor,mid,smoothstep(0.,.2,h)); col=mix(col,zen,smoothstep(.1,.9,h));
  // Rayleigh散乱: (1+mu^2) の位相で太陽と直交方向が相対的に青く残る
  float rayPh=.75+.25*mu*mu;
  col+=vec3(.10,.20,.42)*rayPh*day*exp(-h*1.6)*.35;
  // Mie前方散乱: 太陽周りの白〜橙のハロー（地平近くで強い）
  float mie=hgPhase(max(mu,0.),.72);
  vec3 mieCol=mix(vec3(.55,.20,.14),vec3(1.,.72,.44),tw);
  col+=mieCol*mie*exp(-h*2.6)*(.028+.05*tw);
  // 夕焼けの帯: 太陽が沈むほど帯の中心が少し上がる
  vec3 glowCol=mix(vec3(.50,.14,.13),vec3(1.,.56,.25),tw);
  float beltH=clamp(.05-sy*.45,.02,.20);
  float belt=pow(az,2.6)*exp(-abs(h-beltH)*5.2)*(.30+.70*tw);
  col+=glowCol*belt*.52;
  col+=glowCol*pow(max(mu,0.),5.)*.26+vec3(1.,.78,.5)*pow(max(mu,0.),36.)*.30*tw;
  // 反対側: 地球影（青灰の帯）＋その上のビーナスベルト（薄紅）。薄明で最も出る
  float oppAz=pow(max(-dot(hd,sd),0.),2.);
  float twilight=smoothstep(-.28,-.06,sy)*(1.-smoothstep(.0,.16,sy));
  float earthShadow=oppAz*exp(-h*7.)*twilight;
  col=mix(col,vec3(.16,.20,.34),earthShadow*.55);
  float venus=oppAz*exp(-abs(h-.17)*8.)*twilight;
  col+=vec3(.42,.20,.26)*venus*.45;
  return col;
}
vec3 sunDisc(vec3 d){ float c=dot(d,u_sunDir); float s=smoothstep(.99988,.99995,c)*smoothstep(-.09,-.03,u_sunDir.y); return vec3(1.,.93,.78)*s*4.; }
// 星: 日没後にだけ出る。方位角は整数周期で継ぎ目なし
vec3 starField(vec3 d){
  float night=1.-smoothstep(-.14,-.02,u_sunDir.y);
  if(night<.01||d.y<.02) return vec3(0.);
  vec2 uv=vec2(atan(d.z,d.x)*14.3239,asin(clamp(d.y,-1.,1.))*28.6479);
  vec2 cell=floor(uv), f=fract(uv)-.5;
  float h1=hash12(cell);
  vec2 off=vec2(hash12(cell+7.3),hash12(cell+3.1))-.5;
  float dist=length(f-off*.7);
  float star=pow(h1,18.)*(1.-smoothstep(.02,.16,dist));
  float twinkle=.75+.25*sin(u_env.z*(2.+h1*4.)+h1*40.);
  float horizonFade=smoothstep(.02,.22,d.y);
  vec3 tint=mix(vec3(.75,.82,1.),vec3(1.,.88,.72),hash12(cell+11.7));
  return tint*star*twinkle*night*horizonFade*1.6;
}
vec4 cloudLayer(vec3 d, float lite){
  if(d.y<.012) return vec4(0.);
  vec2 uv=d.xz/(d.y+.14); uv*=vec2(.85,1.7); uv+=vec2(u_env.z*.0035,u_env.z*.0008);
  vec2 q=uv*1.25; float w=fbm3(uv*.7)*1.3;
  float n=fbm4(q+w);
  if(lite<.5) n+=(fbm3(q*2.7+w)-.5)*.14;
  float cov=smoothstep(.50,.78,n);
  cov*=mix(.55,1.,fbm3(vec2(uv.x*2.,uv.y*5.5)+4.));
  cov*=smoothstep(.012,.13,d.y)*(1.-.4*smoothstep(.55,1.,d.y));
  if(cov<.004) return vec4(0.);
  float sy=u_sunDir.y; float tw=smoothstep(-.3,.1,sy); float day=smoothstep(-.25,.12,sy);
  float edge=.5;
  if(lite<.5){ vec2 so=normalize(u_sunDir.xz)*.06; float n2=fbm4((uv+so)*1.25+fbm3((uv+so)*.7)*1.3); edge=clamp((n-n2)*7.+.5,0.,1.); }
  float sn=pow(max(dot(normalize(vec3(d.x,max(d.y,.0)*.6,d.z)),u_sunDir),0.),2.);
  vec3 shadowC=mix(vec3(.07,.07,.14),vec3(.40,.38,.50),day);
  vec3 litC=mix(vec3(.45,.17,.19),vec3(1.,.60,.34),tw)*(.75+.9*sn);
  vec3 cc=mix(shadowC,litC,clamp(edge*.65+sn*.55,0.,1.));
  // 雲の縁の光（シルバーライニング）: 太陽側の縁だけ強く光る
  cc+=vec3(1.,.62,.34)*pow(clamp(edge,0.,1.),3.)*sn*.55*tw;
  // 雲底の陰: 厚い所ほど下側が暗く青みを帯びる
  cc*=1.-.28*cov*(1.-clamp(edge,0.,1.));
  cc=mix(cc,cc*vec3(.92,.95,1.08),.35*(1.-sn));
  return vec4(cc,cov*.82);
}
vec3 fogColorDir(vec3 dir){ return skyGrad(normalize(vec3(dir.x,max(dir.y,0.)*.25+.03,dir.z)))*vec3(.96,.98,1.); }
// 高度霧の解析積分: 密度 rho(y)=rho0*exp(-y/H) を視線に沿って積分した光学的厚さ
float heightFogTau(float rho0,float H,vec3 dir,float dist){
  float camE=exp(-max(u_cam.y,0.)/H);
  float k=dir.y/H;
  float integ=abs(k)<1e-5?dist:(1.-exp(-k*dist))/k;
  return rho0*camE*max(integ,0.);
}
vec3 applyFog(vec3 col, vec3 wp){
  vec3 v=wp-u_cam; float dist=length(v); vec3 dir=v/max(dist,1e-3);
  float fogAmt=max(u_tune.x,0.);
  // 基本の空気遠近（スケールハイト約170m）
  float tau=heightFogTau(.00042*fogAmt,170.,dir,dist);
  // 湖面近くの霧層（スケールハイト約13m）: 距離で育ち、場所で濃淡が付く
  float mistTau=heightFogTau(.0016*fogAmt,13.,dir,dist)*smoothstep(30.,260.,dist);
  vec2 midXZ=(u_cam.xz+wp.xz)*.5;
  mistTau*=.72+.55*vn(midXZ*.004+vec2(u_env.z*.004,0.));
  tau+=mistTau;
  float f=1.-exp(-tau);
  vec3 fc=fogColorDir(dir);
  // 太陽方向の前方散乱: 広いハロー＋狭い芯。霧が太陽側で暖かく光る
  float sd=max(dot(dir,u_sunDir),0.);
  fc+=vec3(1.,.52,.24)*(pow(sd,6.)*.10+pow(sd,32.)*.24+hgPhase(sd,.62)*.012)*dayAmt();
  return mix(col,fc,clamp(f,0.,.96));
}
vec3 ambientAt(vec3 n){
  vec3 s=mix(skyGrad(normalize(vec3(n.x,.18,n.z))),skyGrad(vec3(0.,1.,0.)),clamp(n.y,0.,1.));
  float g=clamp(-n.y,0.,1.);
  return s*(.46+.22*clamp(n.y*.5+.5,0.,1.))*(1.-g*.55)+vec3(.050,.058,.080)*(.35+.65*dayAmt());
}
`;

  // ---------------- 空 ----------------
  const SKY = {
    fragment: `
      vec3 d=normalize(v_world-u_cam);
      vec3 col=skyGrad(d);
      col+=starField(d);
      vec4 cl=cloudLayer(d,0.);
      col=mix(col,cl.rgb,cl.a);
      col+=sunDisc(d)*(1.-cl.a*.85);
      outColor=vec4(col,1.);`
  };

  // ---------------- 湖 ----------------
  const WATER = {
    fcommon: `
float hmH(vec2 xz){ return texture(u_map,hmUV(xz)).r*HMAXV; }
vec3 mountainColor(vec3 p, vec3 n){
  float sl=1.-n.y;
  vec4 hm=texture(u_map,hmUV(p.xz));
  float n1=fbm3(p.xz*.07);
  vec3 meadow=mix(vec3(.115,.155,.075),vec3(.20,.20,.095),clamp(n1*1.5-.25,0.,1.));
  vec3 scree=mix(vec3(.24,.215,.185),vec3(.30,.26,.22),vn(p.xz*.3));
  vec3 rk=mix(vec3(.295,.28,.27),vec3(.35,.275,.21),vn(p.xz*.21+p.y*.1));
  rk*=.93+.07*sin(p.y*.5+vn(p.xz*.05)*6.);
  vec3 alb=mix(meadow,scree,smoothstep(.30,.48,sl+.12*(n1-.5)));
  alb=mix(alb,rk,smoothstep(.45,.66,sl+.10*(n1-.5)+.08*smoothstep(150.,600.,p.y)));
  float snow=smoothstep(215.,330.,p.y+110.*(n1-.5))*(1.-smoothstep(.36,.72,sl)*.70);
  alb=mix(alb,vec3(.80,.84,.90),snow);
  float shore=1.-smoothstep(0.,.8,p.y);
  alb=mix(alb,vec3(.20,.185,.16),shore*.8);
  float nl=max(dot(n,u_sunDir),0.);
  float occ=mix(1.,mix(.16,1.,hm.a),1.-smoothstep(.02,.30,u_sunDir.y));
  return alb*(u_sunCol*nl*dayAmt()*occ+ambientAt(n)*1.05*mix(.55,1.,hm.b));
}

// 方向性細波: 流れ方向（風下=岸へ向かう向き）を中心に波向きを集める。
// 距離で帯域制限し、消えた細波のエネルギーは斜面分散として返して反射ぼかしに使う。
// 戻り値: xy=勾配, z=斜面分散（粗さの素）
vec3 waveGradVar(vec2 p, float dist){
  float t=u_env.z; vec2 g=vec2(0.); float varr=0.;
  vec2 flow=normalize(vec2(.72,.42));
  float fp=dist*.0011;
  for(int i=0;i<6;i++){
    float fi=float(i);
    float spread=mix(.85,.26,fi/5.);
    float ang=sin(fi*2.39+1.1)*spread;
    float ca=cos(ang), sa=sin(ang);
    vec2 dir=vec2(flow.x*ca-flow.y*sa,flow.x*sa+flow.y*ca);
    float k=.50*pow(1.68,fi); float lam=6.2831853/k;
    float w=smoothstep(2.2*fp,7.*fp,lam);
    float ph=dot(dir,p)*k-t*(.55+.09*fi)*sqrt(k)*1.4+fi*2.3;
    float ampScale=mix(1.,u_tune.y,fi/5.);
    float s=.026/(1.+.38*fi)*u_env.y*ampScale;
    g+=dir*cos(ph)*s*w;
    varr+=s*s*(.35+.65*(1.-w));
  }
  return vec3(g,varr);
}
vec3 waterShade(vec3 P, vec3 R, float rough){
  // 反射の縦ぼかし: 斜面分散ぶん、空の色を上下に平均した色へ寄せる
  vec3 skyc=skyGrad(R);
  vec3 skyBlur=skyGrad(normalize(R+vec3(0.,.10+rough*.45,0.)));
  skyc=mix(skyc,skyBlur,clamp(rough*1.7,0.,.65));
  vec4 cl=cloudLayer(R,1.);
  skyc=mix(skyc,cl.rgb,cl.a*(1.-rough*.5));
  skyc+=sunDisc(R)*(1.-cl.a*.8)*(1.-rough*.75);
  // ハイトマップをレイマーチして山・岸の反射を得る
  float t=14.; float pt=t; bool hit=false; vec3 hp=P; float hitT=0.;
  for(int i=0;i<48;i++){
    if(float(i)>=u_env.w) break;
    vec3 p=P+R*t;
    if(p.y>HMAXV) break;
    vec2 uv=hmUV(p.xz);
    if(uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.) break;
    float hh=hmH(p.xz); float dl=p.y-hh;
    if(dl<0.){
      float a=pt,b=t;
      for(int j=0;j<5;j++){ float m=(a+b)*.5; vec3 q=P+R*m; if(q.y<hmH(q.xz)) b=m; else a=m; }
      hp=P+R*b; hit=true; hitT=b; break;
    }
    pt=t; t+=max(5.,dl*.55+t*.05);
  }
  vec3 outc=skyc;
  if(hit){
    float e=14.; float h0=hmH(hp.xz);
    vec3 n=normalize(vec3(h0-hmH(hp.xz+vec2(e,0.)),e,h0-hmH(hp.xz+vec2(0.,e))));
    vec3 mc=mountainColor(hp,n);
    mc=applyFog(mc,hp);
    // 遠い山の反射ほど縦にぼけて空気の色へ溶ける（斜面分散の近似）
    float blurAmt=clamp(rough*1.5,0.,.55)*smoothstep(80.,900.,hitT);
    mc=mix(mc,fogColorDir(R),blurAmt*.6);
    float lum=dot(mc,vec3(.299,.587,.114));
    mc=mix(mc,vec3(lum),blurAmt*.25);
    outc=mc;
  }
  return outc;
}`,
    fragment: `
      vec3 P=v_world; vec3 Vv=u_cam-P; float dist=length(Vv); Vv/=dist;
      vec3 wv=waveGradVar(P.xz,dist);
      vec2 g=wv.xy;
      // 微細さざ波（近距離のみ、流れ方向に引き伸ばした異方性ノイズ）
      float nf=1.-smoothstep(20.,160.,dist);
      vec2 flow=normalize(vec2(.72,.42)); vec2 perp=vec2(-flow.y,flow.x);
      vec2 fp2=vec2(dot(P.xz,flow),dot(P.xz,perp));
      vec2 mp=vec2(fp2.x*.55-u_env.z*.22,fp2.y*2.4+u_env.z*.05);
      vec2 mg=vec2(vn(mp)-vn(mp+vec2(.37,.0)),vn(mp)-vn(mp+vec2(.0,.37)));
      g+=(flow*mg.x+perp*mg.y)*nf*.020*u_env.y*u_tune.y*3.;
      vec3 N=normalize(vec3(-g.x,1.,-g.y));
      float rough=clamp(.055+sqrt(wv.z)*1.35+.10*smoothstep(80.,900.,dist),.05,.42);
      float cosv=max(dot(N,Vv),0.);
      float F=.02+.98*pow(1.-cosv,5.);
      vec3 R=reflect(-Vv,N); R.y=abs(R.y)+.003;
      vec3 refl=waterShade(P,R,rough);
      // GGX的な太陽の光の道: 粗さで広がって弱まる
      vec3 Hv=normalize(Vv+u_sunDir);
      float ndh=max(dot(N,Hv),0.); float ndl=max(dot(N,u_sunDir),0.);
      float alpha=max(rough,.035); float a2=alpha*alpha;
      float denom=ndh*ndh*(a2-1.)+1.;
      float D=a2/(3.14159*denom*denom);
      float kk=alpha*.5;
      float G=(ndl/max(ndl*(1.-kk)+kk,1e-4))*(cosv/max(cosv*(1.-kk)+kk,1e-4));
      float sunVis=smoothstep(-.06,.02,u_sunDir.y);
      vec3 specSun=vec3(1.,.68,.40)*D*G*F/(4.*max(cosv,.03))*.55*sunVis;
      specSun=specSun/(1.+specSun*.35);
      refl+=specSun;
      refl+=vec3(1.,.6,.3)*pow(max(dot(R,u_sunDir),0.),28.)*.08*dayAmt();
      vec4 hm=texture(u_map,hmUV(P.xz)); float depth=hm.g*WDEPTH;
      // 波長別の吸収（Beer-Lambert）: 赤から先に消え、深いほど青緑が残る
      vec3 deepC=vec3(.006,.035,.050), shalC=vec3(.075,.140,.120);
      vec3 absorb=exp(-depth*vec3(.85,.38,.28));
      vec3 body=deepC+(shalC-deepC)*absorb;
      body*=(.30+.70*dayAmt()); body+=ambientAt(vec3(0.,1.,0.))*.10;
      // 浅瀬の散乱: 太陽側を見たとき水中の光が透けて青緑に光る
      float fwdS=pow(max(dot(-Vv,u_sunDir),0.),3.);
      body+=vec3(.02,.16,.14)*fwdS*exp(-depth*.55)*dayAmt()*smoothstep(0.,.4,depth);
      vec3 bed=vec3(.14,.125,.10)*(.4+.6*dayAmt())*(ambientAt(vec3(0.,1.,0.))*1.4+u_sunCol*.05);
      bed*=exp(-depth*vec3(1.1,.55,.45));
      body=mix(bed,body,1.-exp(-depth*1.2));
      // 岸際フェード: 浅いほど反射を弱めて湖底を見せる
      float shoreFade=smoothstep(.02,.9,depth);
      float F2=clamp(F*mix(.25,1.,shoreFade),0.,1.);
      vec3 col=mix(body,refl,F2);
      // 寄せては返す泡の帯: 水深の等高線に沿って岸へ進む帯＋縁の静かな泡
      float foamBand=sin(depth*7.-u_env.z*1.4+vn(P.xz*.35)*4.5);
      float foam=smoothstep(.55,.95,foamBand)*(1.-smoothstep(.15,1.1,depth))*smoothstep(0.,.05,depth);
      foam+=(1.-smoothstep(0.,.12,depth))*.45;
      foam*=clamp(.35+.65*vn(P.xz*1.7+u_env.z*.15),0.,1.);
      vec3 foamC=vec3(.62,.60,.57)*(.30+.70*dayAmt())+vec3(1.,.6,.32)*fwdS*.10*dayAmt();
      col=mix(col,foamC,clamp(foam,0.,1.)*.75);
      col=applyFog(col,P);
      outColor=vec4(col,1.);`
  };

  // ---------------- 地形（主役。飾りは置かない） ----------------
  const TERRAIN = {
    fragment: `
      vec3 P=v_world; vec3 Ng=normalize(v_normal); float dist=length(P-u_cam);
      float slope=1.-Ng.y; float h=P.y;
      vec4 hm=texture(u_map,hmUV(P.xz));
      float aoB=hm.b;
      // 太陽が高いほどベイクした山影は弱める（ベイクは夕方の高度の近似）
      float sunOcc=mix(1.,mix(.16,1.,hm.a),1.-smoothstep(.02,.30,u_sunDir.y));
      // 多段の法線細部。遠い段から消して、消えた細部は明暗のちらつきにしない
      float f1=1.-smoothstep(120.,700.,dist);
      float f2=1.-smoothstep(35.,220.,dist);
      float f3=1.-smoothstep(8.,70.,dist);
      float rockiness=smoothstep(.28,.55,slope);
      vec2 q1=P.xz*.16; float b0=fbm3(q1), bx=fbm3(q1+vec2(.3,0.)), bz=fbm3(q1+vec2(0.,.3));
      vec2 q2=P.xz*1.35; float c0=vn(q2), cx=vn(q2+vec2(.35,0.)), cz=vn(q2+vec2(0.,.35));
      vec2 q3=P.xz*6.5; float d0=vn(q3), dx=vn(q3+vec2(.4,0.)), dz=vn(q3+vec2(0.,.4));
      vec3 Nn=normalize(Ng
        +vec3(b0-bx,0.,b0-bz)*(1.5+2.2*rockiness)*f1
        +vec3(c0-cx,0.,c0-cz)*(.9+1.8*rockiness)*f2
        +vec3(d0-dx,0.,d0-dz)*(.55+.9*rockiness)*f3);
      float n1=fbm3(P.xz*.07); float n2=vn(P.xz*1.3); float n3=vn(P.xz*7.);
      float moist=clamp((1.-aoB)*1.6+(1.-smoothstep(4.,60.,h))*.5,0.,1.);
      // 草原（高山の草地。木や草の株は置かず、色と明暗だけで表す）
      vec3 meadowA=vec3(.105,.150,.070), meadowB=vec3(.225,.215,.100), meadowWet=vec3(.055,.095,.055);
      vec3 meadow=mix(meadowA,meadowB,clamp(n1*1.5-.25+.22*n3,0.,1.));
      meadow=mix(meadow,meadowWet,moist*.65);
      meadow*=.82+.36*n2;
      // 礫・スクリー（崩れた土砂。急斜面の下と中斜度に溜まる）
      vec3 scree=mix(vec3(.235,.210,.180),vec3(.315,.270,.225),n3)*(.78+.44*n2);
      scree*=.90+.10*sin(h*1.4+n1*9.);
      // 岩（地層の帯と、縦に流れる濡れ筋）
      vec3 rockA=vec3(.295,.280,.270), rockB=vec3(.355,.275,.210);
      vec3 rk=mix(rockA,rockB,vn(P.xz*.21+h*.1));
      rk*=.76+.48*vn(P.xz*3.1+h*.6);
      float strata=.92+.08*sin(h*.55+vn(P.xz*.05)*7.);
      rk*=strata;
      float streak=vn(vec2((P.x+P.z)*.55,h*.045));
      rk*=1.-.30*smoothstep(.55,.85,streak)*rockiness;
      float screeAmt=smoothstep(.30,.48,slope+.14*(n1-.5)-.06*moist);
      float rockAmt=smoothstep(.46,.68,slope+.16*(n1-.5)+.09*smoothstep(150.,600.,h));
      vec3 alb=mix(meadow,scree,screeAmt);
      alb=mix(alb,rk,rockAmt);
      // 岸: 砂利の浜と、水際の濡れ帯
      float shore=1.-smoothstep(.0,.65,h+.25*(n2-.5));
      vec3 gravel=mix(vec3(.195,.180,.160),vec3(.29,.26,.225),n3)*(.8+.4*n2);
      alb=mix(alb,gravel,shore*(1.-rockAmt*.5));
      float wet=1.-smoothstep(-.1,.55,h+.18*(n2-.5));
      alb*=mix(1.,.48,wet);
      // 湖底の堆積物（浅瀬で水越しに見える分）
      float bedAmt=1.-smoothstep(-2.2,-.2,h);
      alb=mix(alb,vec3(.16,.15,.125)*(.8+.4*n2),bedAmt*.85);
      // 雪: 高さと斜度と方位（北向き斜面に残る）。縁はノイズで崩す
      float north=clamp(-Ng.z*.5+.5,0.,1.);
      float snowLine=225.-55.*north+110.*(n1-.5)+40.*(n2-.5);
      float snow=smoothstep(snowLine,snowLine+115.,h)*(1.-smoothstep(.38,.72,slope)*.72);
      snow*=smoothstep(.25,.6,snow+.35*(n2-.5));
      alb=mix(alb,vec3(.82,.86,.92),snow);
      vec3 amb=ambientAt(Nn)*mix(.5,1.,aoB);
      vec3 col=alb*(light*sunOcc+amb);
      col+=spec*(.03+.9*wet*wet+.22*snow+.05*rockAmt)*u_specGain*sunOcc;
      vec3 Vv=normalize(u_cam-P);
      float rim=pow(1.-max(dot(Nn,Vv),0.),3.)*clamp(dot(Nn,u_sunDir)+.35,0.,1.)*dayAmt();
      col+=u_sunCol*rim*.06*(1.-snow*.5)*sunOcc;
      // 雪のきらめき: 近距離だけ、太陽の反射方向で結晶が光る
      float glint=pow(hash12(floor(P.xz*14.)+floor(P.y*14.)*7.31),40.);
      float glintDir=pow(max(dot(reflect(-u_sunDir,Nn),Vv),0.),6.);
      col+=vec3(1.,.85,.65)*glint*glintDir*snow*f3*dayAmt()*1.4*sunOcc;
      outColor=vec4(applyFog(col,P),1.);`
  };

  // ---------------- 頂点側共通（風揺れ） ----------------
  // hf は a_color.g（木: 高さの割合 / 草: 葉の割合）。根元は動かさず、先ほど揺れる。
  // 突風（ゆっくりしたうねり）と細かい震えを重ねる。amp はワールド単位の最大変位の目安。
  const VCOMMON = `
vec3 windSway(vec3 wp, float hf, float amp){
  float t=u_env.z;
  float gust=.55+.45*sin(t*.37+wp.x*.021+wp.z*.017)*sin(t*.23-wp.z*.013);
  float ph=t*1.35+wp.x*.14+wp.z*.10;
  float sw=(sin(ph)+.5*sin(ph*2.37+1.7)+.22*sin(ph*4.3+wp.x*.6))*u_env.y*gust;
  float bend=hf*hf*(.65+.35*hf);
  return vec3(sw*amp*bend, -abs(sw)*amp*bend*.18, cos(ph*.83+1.2)*sw*amp*.55*bend);
}
`;

  // ---------------- 針葉樹 ----------------
  // v_color: r=枝の陰(AO)×個体差, g=高さの割合, b=0:葉 1:樹皮 2:枯れ木
  // v_uv: 葉は x=-1..1（枝の横）, y=0..1（枝の付け根→先）。幹は x=周方向, y=高さの割合
  const TREE = {
    vertex: `
      { wp.xyz += windSway(wp.xyz, a_color.g, u_swayAmp); }`,
    fragment: `
      vec3 P=v_world; float hf=v_color.g; float kind=v_color.b;
      vec3 Nn=normalize(v_normal); if(!gl_FrontFacing) Nn=-Nn;
      vec3 Vv=normalize(u_cam-P); float dist=length(P-u_cam);
      float tip=v_uv.y;
      float detail=1.-smoothstep(55.,210.,dist);
      if(kind<.5){
        // 針葉の房: 縁をギザギザに切り、房の中にも隙間を開けて空が透けるようにする。
        // 遠くでは切り抜きを弱め、ちらつきと痩せを防ぐ（帯域制限）。
        float ax=abs(v_uv.x);
        float teeth=abs(fract(tip*8.+ax*1.7+vn(P.xz*.8+P.y*.5)*.6)-.5)*2.;
        float edge=1.04-.30*teeth*smoothstep(.15,.95,tip)-.16*smoothstep(.8,1.,tip);
        float clump=vn(vec2(v_uv.x*2.6+vn(P.xz*.35)*4.,tip*11.+P.y*.35));
        float hole=(smoothstep(.45,1.,ax)*.42+smoothstep(.72,1.,tip)*.30)*detail;
        if(ax>edge || clump<hole*.55) discard;
      }
      vec3 alb; float ao; float transl=0.;
      if(kind<.5){
        // 葉: 奥は青みのある深い緑、先と上の房ほど暖かい緑。房ごとの濃淡を付ける
        float cl=vn(P.xz*.55+P.y*.45);
        float cl2=vn(P.xz*2.4-P.y*1.1);
        vec3 deep=vec3(.030,.062,.048), mid=vec3(.062,.108,.058), lit=vec3(.135,.165,.075);
        alb=mix(deep,mid,clamp(hf*1.15+.35*(cl-.5),0.,1.));
        alb=mix(alb,lit,clamp(tip*.55+hf*.35-.25+.3*(cl2-.5),0.,1.));
        alb*=.72+.55*v_color.r;
        alb*=.86+.28*cl2;
        // 枝の中心線の陰（中心の軸が暗く、両側の針葉が光を受ける）
        alb*=1.-.34*(1.-smoothstep(0.,.30,abs(v_uv.x)))*detail;
        // 法線を房の粒で乱し、平らな板に見せない
        float e=.22; float b0=vn(P.xz*2.2+P.y*1.4);
        Nn=normalize(Nn+vec3(b0-vn(P.xz*2.2+vec2(e,0.)+P.y*1.4),.35*(cl2-.5),b0-vn(P.xz*2.2+vec2(0.,e)+P.y*1.4))*(1.5*detail+.35));
        ao=clamp(.30+.70*tip,0.,1.)*clamp(.45+.65*hf,0.,1.);
        transl=tip*(.35+.65*ao);
        // 上の房に薄く積もる雪（高い所だけ）
        float snowD=smoothstep(.55,.92,Nn.y)*smoothstep(90.,190.,P.y)*smoothstep(.4,.9,hf);
        alb=mix(alb,vec3(.78,.82,.88),snowD*.55);
      } else {
        // 樹皮: 縦に伸びた割れ目と板状の剥がれ。枯れ木は灰色に褪せる
        float fiss=vn3(P*vec3(5.5,1.1,5.5));
        float plate=vn3(P*vec3(2.2,.55,2.2)+4.);
        float crack=smoothstep(.58,.78,fiss);
        vec3 bark=mix(vec3(.115,.082,.058),vec3(.070,.052,.040),crack);
        bark=mix(bark,vec3(.165,.125,.092),smoothstep(.55,.85,plate)*.6);
        bark*=.82+.36*vn3(P*14.);
        vec3 dead=mix(vec3(.34,.32,.29),vec3(.22,.21,.19),crack);
        dead*=.85+.3*vn3(P*11.+7.);
        alb=kind>1.5?dead:bark;
        // 根元の苔（低い所・湿った側）
        float moss=smoothstep(.16,.02,hf)*smoothstep(.45,.75,vn3(P*2.6+9.));
        alb=mix(alb,vec3(.075,.115,.045),moss*.7);
        float e=.14; float b0=vn3(P*vec3(5.5,1.1,5.5));
        Nn=normalize(Nn+vec3(b0-vn3((P+vec3(e,0.,0.))*vec3(5.5,1.1,5.5)),0.,b0-vn3((P+vec3(0.,0.,e))*vec3(5.5,1.1,5.5)))*(2.2*detail+.4));
        ao=.72+.28*hf;
      }
      vec3 amb=ambientAt(Nn);
      vec3 col=alb*(light*ao+amb*(.55+.45*ao));
      // 逆光透過: 太陽を背にした針葉の先が透けて暖かく光る
      float back=pow(max(dot(-Vv,u_sunDir),0.),3.)*dayAmt();
      col+=vec3(1.,.52,.20)*back*transl*.34*(1.-smoothstep(70.,420.,dist)*.55);
      col+=vec3(1.,.62,.30)*pow(max(dot(-Vv,u_sunDir),0.),10.)*transl*.16*dayAmt();
      // 空の縁光
      float rim=pow(1.-max(dot(Nn,Vv),0.),3.)*clamp(dot(Nn,u_sunDir)+.35,0.,1.)*dayAmt();
      col+=u_sunCol*rim*.045;
      outColor=vec4(applyFog(col,P),1.);`
  };

  // ---------------- 岩 ----------------
  // v_color: r=窪みの陰(AO)×個体差, g=苔の付きやすさ, b=地層の位相
  const ROCK = {
    fragment: `
      vec3 P=v_world; vec3 Nn=normalize(v_normal); if(!gl_FrontFacing) Nn=-Nn;
      vec3 Vv=normalize(u_cam-P); float dist=length(P-u_cam);
      float df=1.-smoothstep(28.,190.,dist);
      float mf=1.-smoothstep(160.,700.,dist);
      // 細部の法線（3段。遠い段から消す）
      { float e=.10; vec3 pp=P*3.2; float b0=vn3(pp);
        Nn=normalize(Nn+vec3(b0-vn3(pp+vec3(e,0.,0.)),b0-vn3(pp+vec3(0.,e,0.)),b0-vn3(pp+vec3(0.,0.,e)))*(2.6*df+.5*mf));
        vec3 pq=P*10.5; float c0=vn3(pq);
        Nn=normalize(Nn+vec3(c0-vn3(pq+vec3(e,0.,0.)),c0-vn3(pq+vec3(0.,e,0.)),c0-vn3(pq+vec3(0.,0.,e)))*(1.5*df));
        vec3 pr=P*30.; float d0=vn3(pr);
        Nn=normalize(Nn+vec3(d0-vn3(pr+vec3(e,0.,0.)),d0-vn3(pr+vec3(0.,e,0.)),d0-vn3(pr+vec3(0.,0.,e)))*(.8*df)); }
      float n=vn3(P*1.7), n2=vn3(P*6.), n3=vn3(P*20.);
      // 地層: 高さの帯をノイズで歪め、帯ごとに色と硬さ（明暗）を変える
      float strata=sin(P.y*1.35+v_color.b*6.28+vn3(P*.55)*5.5);
      vec3 rock=mix(vec3(.295,.288,.282),vec3(.385,.312,.245),vn3(P*.65+3.));
      rock=mix(rock,vec3(.24,.235,.24),smoothstep(.25,.85,strata)*.45);
      rock*=.68+.52*n;
      rock*=.88+.24*mix(.5,n2,df)+.14*mix(.5,n3,df);
      rock*=.94+.06*strata;
      // 割れ目: ノイズの稜線に沿った細い暗い線と、その縁の欠け
      float ridgeN=1.-abs(vn3(P*2.3+2.)-.5)*2.;
      float crack=smoothstep(.90,.985,ridgeN)*(.35+.65*df);
      float ridge2=1.-abs(vn3(P*5.5+11.)-.5)*2.;
      crack=max(crack,smoothstep(.93,.99,ridge2)*.7*df);
      // 地衣類: 上面と側面の乾いた所に、灰緑と薄橙の斑点
      float up=clamp(Nn.y,0.,1.);
      float lich=smoothstep(.60,.78,vn3(P*3.6+9.))*smoothstep(.05,.45,up)*(.4+.6*mf);
      rock=mix(rock,vec3(.40,.44,.33),lich*.55);
      float lich2=smoothstep(.72,.86,vn3(P*7.5+21.))*df;
      rock=mix(rock,vec3(.48,.34,.20),lich2*.35);
      // 苔: 上向きで湿った窪み（v_color.g）と北向き斜面に
      float north=clamp(-Nn.z*.5+.5,0.,1.);
      float mossN=smoothstep(.42,.72,vn3(P*1.6+7.)*.6+v_color.g*.45+up*.28+north*.12-.18);
      vec3 moss=mix(vec3(.065,.105,.038),vec3(.155,.195,.065),vn3(P*5.5));
      moss*=.8+.4*n3*df+.2*(1.-df);
      vec3 alb=mix(rock,moss,mossN*smoothstep(.22,.72,up));
      alb*=1.-.58*crack;
      // 窪みの陰と、角の擦れ（明るい縁）
      alb*=.55+.45*v_color.r;
      float edgeWear=smoothstep(.55,.95,up)*smoothstep(.5,.85,n2)*df;
      alb*=1.+.10*edgeWear;
      // 水際の濡れ帯: 暗くなって艶が出る。水中は藻で緑みを帯びる
      float wet=1.-smoothstep(-.05,.85,P.y+.15*(n2-.5));
      alb*=mix(1.,.46,wet);
      alb=mix(alb,vec3(.06,.10,.06),smoothstep(0.,-.7,P.y)*.55);
      // 高い岩の上面の雪
      float snowDust=smoothstep(.5,.9,up)*smoothstep(105.,240.,P.y);
      snowDust*=smoothstep(.35,.65,snowDust+.4*(n2-.5));
      alb=mix(alb,vec3(.80,.84,.90),snowDust*.85);
      vec3 amb=ambientAt(Nn);
      vec3 col=alb*(light+amb);
      col+=spec*(.06+1.15*wet*wet+.18*snowDust)*u_specGain;
      float rim=pow(1.-max(dot(Nn,Vv),0.),2.6)*clamp(dot(Nn,u_sunDir)+.30,0.,1.)*dayAmt();
      col+=u_sunCol*rim*.085;
      outColor=vec4(applyFog(col,P),1.);`
  };

  // ---------------- 草（前景に最小限） ----------------
  // v_color: r=乾き具合×個体差, g=葉の割合(0..1)
  const GRASS = {
    vertex: `
      { wp.xyz += windSway(wp.xyz, a_color.g, u_swayAmp); }`,
    fragment: `
      vec3 P=v_world; float t=v_color.g; float dry=clamp(v_color.r-.75,0.,1.);
      vec3 base=vec3(.040,.065,.030);
      vec3 mid=mix(vec3(.105,.155,.055),vec3(.20,.185,.075),dry);
      vec3 tipc=mix(vec3(.22,.26,.10),vec3(.35,.30,.135),dry);
      vec3 alb=mix(mix(base,mid,smoothstep(0.,.5,t)),tipc,smoothstep(.5,1.,t));
      alb*=.85+.3*vn(P.xz*3.5+P.y*2.);
      vec3 Nn=normalize(v_normal); if(!gl_FrontFacing) Nn=-Nn;
      vec3 Vv=normalize(u_cam-P);
      vec3 amb=ambientAt(normalize(vec3(Nn.x*.4,1.,Nn.z*.4)));
      vec3 col=alb*(light*(.35+.65*t)+amb*(.5+.5*t));
      float back=pow(max(dot(-Vv,u_sunDir),0.),2.5)*dayAmt();
      col+=vec3(1.,.58,.24)*back*.5*t*t;
      outColor=vec4(applyFog(col,P),1.);`
  };

  root.Shaders = { HM, FCOMMON, VCOMMON, SKY, WATER, TERRAIN, TREE, ROCK, GRASS };
})(window);
