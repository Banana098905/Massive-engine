/* shaders.js — 景色デモ用のGLSL。MASSIVE ENGINE の Material.custom フック（本デモ用パッチ）に渡す。 */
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

vec3 skyGrad(vec3 d){
  float sy=u_sunDir.y; float day=smoothstep(-.25,.12,sy);
  float h=clamp(d.y,0.,1.);
  vec3 zen=mix(vec3(.010,.020,.065),vec3(.075,.165,.36),day);
  vec3 mid=mix(vec3(.045,.065,.15),vec3(.30,.44,.62),day);
  vec3 hor=mix(vec3(.09,.09,.19),vec3(.62,.64,.72),day);
  vec3 col=mix(hor,mid,smoothstep(0.,.2,h)); col=mix(col,zen,smoothstep(.1,.9,h));
  vec2 hd=normalize(d.xz+vec2(1e-4)); vec2 sd=normalize(u_sunDir.xz);
  float az=max(dot(hd,sd),0.);
  float sdot=max(dot(d,u_sunDir),0.);
  float tw=smoothstep(-.3,.1,sy);
  vec3 glowCol=mix(vec3(.50,.14,.13),vec3(1.,.56,.25),tw);
  float belt=pow(az,2.6)*exp(-h*4.2)*(.30+.70*tw);
  col+=glowCol*belt*.50;
  col+=glowCol*pow(sdot,5.)*.26+vec3(1.,.78,.5)*pow(sdot,36.)*.30*tw;
  float opp=pow(max(-dot(hd,sd),0.),2.)*exp(-h*5.)*tw;
  col=mix(col,col*vec3(.9,.88,1.05)+vec3(.05,.03,.07)*opp,.6);
  return col;
}
vec3 sunDisc(vec3 d){ float c=dot(d,u_sunDir); float s=smoothstep(.99988,.99995,c)*smoothstep(-.09,-.03,u_sunDir.y); return vec3(1.,.93,.78)*s*4.; }
vec4 cloudLayer(vec3 d, float lite){
  if(d.y<.012) return vec4(0.);
  vec2 uv=d.xz/(d.y+.14); uv*=vec2(.85,1.7); uv+=vec2(u_env.z*.0035,u_env.z*.0008);
  vec2 q=uv*1.25; float w=fbm3(uv*.7)*1.3;
  float n=fbm4(q+w);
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
  return vec4(cc,cov*.82);
}
vec3 fogColorDir(vec3 dir){ return skyGrad(normalize(vec3(dir.x,max(dir.y,0.)*.25+.03,dir.z)))*vec3(.96,.98,1.); }
vec3 applyFog(vec3 col, vec3 wp){
  vec3 v=wp-u_cam; float dist=length(v); vec3 dir=v/max(dist,1e-3);
  float yAvg=(wp.y+u_cam.y)*.5;
  float dens=.00050*exp(-max(yAvg,0.)*.0030);
  dens+=.00085*exp(-max(yAvg,0.)/46.)*smoothstep(40.,700.,dist);
  float f=1.-exp(-dist*dens);
  vec3 fc=fogColorDir(dir);
  float sd=max(dot(dir,u_sunDir),0.);
  fc+=vec3(1.,.55,.26)*pow(sd,7.)*.12*dayAmt();
  return mix(col,fc,clamp(f,0.,.96));
}
vec3 ambientAt(vec3 n){
  vec3 s=mix(skyGrad(normalize(vec3(n.x,.18,n.z))),skyGrad(vec3(0.,1.,0.)),clamp(n.y,0.,1.));
  float g=clamp(-n.y,0.,1.);
  return s*(.46+.22*clamp(n.y*.5+.5,0.,1.))*(1.-g*.55)+vec3(.050,.058,.080)*(.35+.65*dayAmt());
}
`;

  const VCOMMON = `
vec3 windSway(vec3 wp, float hf, float amp){
  float ph=u_env.z*1.25+wp.x*.13+wp.z*.09;
  float sw=(sin(ph)+.55*sin(ph*2.31+1.7)+.25*sin(ph*4.1+wp.x*.5))*u_env.y;
  return vec3(sw*amp*hf*hf, 0., cos(ph*.83)*sw*amp*.6*hf*hf);
}
`;

  // ---------------- 空 ----------------
  const SKY = {
    fragment: `
      vec3 d=normalize(v_world-u_cam);
      vec3 col=skyGrad(d);
      vec4 cl=cloudLayer(d,0.);
      col=mix(col,cl.rgb,cl.a);
      col+=sunDisc(d)*(1.-cl.a*.85);
      outColor=vec4(col,1.);`
  };

  // ---------------- 湖 ----------------
  const WATER = {
    fcommon: `
float hmH(vec2 xz){ return texture(u_map,hmUV(xz)).r*HMAXV; }
vec3 mountainColor(vec3 p, vec3 n, float forest){
  float sl=1.-n.y;
  vec3 gr=mix(vec3(.11,.145,.08),vec3(.035,.075,.06),forest*.9);
  vec3 rk=vec3(.30,.285,.28)*(.8+.4*vn(p.xz*.05));
  vec3 alb=mix(gr,rk,smoothstep(.25,.5,sl+.12*(vn(p.xz*.02)-.5)+.08*smoothstep(150.,600.,p.y)));
  float snow=smoothstep(215.,330.,p.y+110.*(vn(p.xz*.012)-.5))*(1.-smoothstep(.36,.72,sl)*.70);
  alb=mix(alb,vec3(.80,.84,.90),snow);
  float nl=max(dot(n,u_sunDir),0.);
  return alb*(u_sunCol*nl*dayAmt()+ambientAt(n)*1.05);
}

vec2 waveGrad(vec2 p, float dist){
  float t=u_env.z; vec2 g=vec2(0.);
  float fp=dist*.0011;
  for(int i=0;i<6;i++){
    float fi=float(i);
    vec2 dir=normalize(vec2(cos(fi*1.91+.7),sin(fi*1.91+.7))+vec2(.55,-.25));
    float k=.55*pow(1.62,fi); float lam=6.2831853/k;
    float w=smoothstep(2.5*fp,7.5*fp,lam);
    float ph=dot(dir,p)*k-t*(.55+.09*fi)*sqrt(k)*1.4+fi*2.3;
    float s=.024/(1.+.35*fi)*u_env.y;
    g+=dir*cos(ph)*s*w;
  }
  return g;
}
vec3 waterShade(vec3 P, vec3 R, vec3 N){
  vec3 skyc=skyGrad(R);
  vec4 cl=cloudLayer(R,1.);
  skyc=mix(skyc,cl.rgb,cl.a);
  skyc+=sunDisc(R)*(1.-cl.a*.8);
  // ハイトマップをレイマーチして山・岸の反射を得る
  float t=14.; float pt=t; bool hit=false; vec3 hp=P;
  for(int i=0;i<40;i++){
    if(float(i)>=u_env.w) break;
    vec3 p=P+R*t;
    if(p.y>HMAXV) break;
    vec2 uv=hmUV(p.xz);
    if(uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.) break;
    float hh=hmH(p.xz); float dl=p.y-hh;
    if(dl<0.){
      float a=pt,b=t;
      for(int j=0;j<5;j++){ float m=(a+b)*.5; vec3 q=P+R*m; if(q.y<hmH(q.xz)) b=m; else a=m; }
      hp=P+R*b; hit=true; break;
    }
    pt=t; t+=max(5.,dl*.55+t*.05);
  }
  vec3 outc=skyc;
  if(hit){
    float e=14.; float h0=hmH(hp.xz);
    vec3 n=normalize(vec3(h0-hmH(hp.xz+vec2(e,0.)),e,h0-hmH(hp.xz+vec2(0.,e))));
    float forest=texture(u_map,hmUV(hp.xz)).b;
    vec3 mc=mountainColor(vec3(hp.x,hp.y+0.,hp.z),n,forest);
    mc=applyFog(mc,hp);
    outc=mc;
  }
  return outc;
}`,
    fragment: `
      vec3 P=v_world; vec3 Vv=u_cam-P; float dist=length(Vv); Vv/=dist;
      vec2 g=waveGrad(P.xz,dist);
      // 微細さざ波（近距離のみ）
      float nf=1.-smoothstep(20.,160.,dist);
      vec2 mp=P.xz*1.9+vec2(u_env.z*.25,-u_env.z*.18);
      g+=nf*.020*u_env.y*vec2(vn(mp)-vn(mp+vec2(.37,.0)),vn(mp)-vn(mp+vec2(.0,.37)))*3.;
      vec3 N=normalize(vec3(-g.x,1.,-g.y));
      float cosv=max(dot(N,Vv),0.);
      float F=.02+.98*pow(1.-cosv,5.);
      vec3 R=reflect(-Vv,N); R.y=abs(R.y)+.003;
      vec3 refl=waterShade(P,R,N);
      float sp=pow(max(dot(R,u_sunDir),0.),260.)*dayAmt();
      refl+=vec3(1.,.72,.42)*sp*1.4+vec3(1.,.6,.3)*pow(max(dot(R,u_sunDir),0.),28.)*.10*dayAmt();
      vec4 hm=texture(u_map,hmUV(P.xz)); float depth=hm.g*WDEPTH;
      vec3 deepC=vec3(.010,.045,.055), shalC=vec3(.075,.130,.115);
      vec3 body=mix(shalC,deepC,1.-exp(-depth*.30));
      body*=(.30+.70*dayAmt()); body+=ambientAt(vec3(0.,1.,0.))*.10;
      vec3 bed=vec3(.14,.125,.10)*(.4+.6*dayAmt())*(ambientAt(vec3(0.,1.,0.))*1.4+u_sunCol*.05);
      body=mix(bed,body,1.-exp(-depth*1.6));
      float F2=clamp(F,0.,1.);
      vec3 col=mix(body,refl,F2);
      col=applyFog(col,P);
      outColor=vec4(col,1.);`
  };

  // ---------------- 地形 ----------------
  const TERRAIN = {
    fragment: `
      vec3 P=v_world; vec3 Ng=normalize(v_normal); float dist=length(P-u_cam);
      float slope=1.-Ng.y; float h=P.y;
      float dfade=1.-smoothstep(50.,260.,dist);
      vec2 q=P.xz*1.9; float b0=fbm3(q), bx=fbm3(q+vec2(.25,0.)), bz=fbm3(q+vec2(0.,.25));
      vec3 Nn=normalize(Ng+vec3(b0-bx,0.,b0-bz)*(2.8+3.*slope)*dfade);
      float n1=fbm3(P.xz*.07); float n2=vn(P.xz*1.3); float n3=vn(P.xz*7.);
      float forest=texture(u_map,hmUV(P.xz)).b;
      vec3 grassA=vec3(.125,.170,.080), grassB=vec3(.215,.215,.100), forestC=vec3(.040,.078,.062);
      vec3 gr=mix(grassA,grassB,clamp(n1*1.5-.25+.22*n3,0.,1.));
      gr*=.82+.36*n2; gr=mix(gr,forestC,forest*.88);
      vec3 rockA=vec3(.30,.285,.275), rockB=vec3(.35,.275,.21);
      vec3 rk=mix(rockA,rockB,vn(P.xz*.21+P.y*.1)); rk*=.78+.44*vn(P.xz*3.1+P.y*.6);
      float rockAmt=smoothstep(.26,.5,slope+.18*(n1-.5)+.09*smoothstep(150.,600.,h)-.10*forest);
      float shore=1.-smoothstep(.0,.65,h+.25*(n2-.5));
      vec3 gravel=mix(vec3(.19,.175,.155),vec3(.28,.25,.22),n3)*(.8+.4*n2);
      float wet=1.-smoothstep(-.1,.55,h);
      vec3 alb=mix(gr,rk,rockAmt);
      alb=mix(alb,gravel,shore*(1.-rockAmt*.5));
      alb*=mix(1.,.55,wet);
      float snow=smoothstep(215.,330.,h+110.*(n1-.5)+40.*(n2-.5))*(1.-smoothstep(.40,.75,slope)*.70);
      alb=mix(alb,vec3(.82,.86,.92),snow);
      vec3 amb=ambientAt(Nn);
      vec3 col=alb*(light+amb);
      col+=spec*(.05+.5*wet)*u_specGain;
      vec3 Vv=normalize(u_cam-P);
      float rim=pow(1.-max(dot(Nn,Vv),0.),3.)*clamp(dot(Nn,u_sunDir)+.35,0.,1.)*dayAmt();
      col+=u_sunCol*rim*.07*(1.-snow*.5);
      outColor=vec4(applyFog(col,P),1.);`
  };

  // ---------------- 針葉樹 ----------------
  const TREE = {
    vertex: `
      { vec3 sway=windSway(wp.xyz,a_color.g,u_swayAmp); wp.xyz+=sway; }`,
    fragment: `
      vec3 P=v_world; float hf=v_color.g; float trunk=step(.5,v_color.b);
      vec3 Nn=normalize(v_normal); if(!gl_FrontFacing) Nn=-Nn;
      vec3 Vv=normalize(u_cam-P); float dist=length(P-u_cam);
      float tip=v_uv.y;
      if(trunk<.5){
        float w=1.-tip; float saw=abs(fract(tip*7.)-.5)*2.;
        float edge=w*(.80+.20*saw);
        if(abs(v_uv.x)>edge*1.08+.10*(1.-tip)) discard;
      }
      float tint=v_color.r;
      vec3 foliage=mix(vec3(.048,.098,.074),vec3(.110,.150,.085),clamp(hf*1.1+.25*(tint-1.),0.,1.))*(.6+.5*v_color.r);
      foliage*=.85+.3*vn(P.xz*.6+P.y*.4);
      vec3 bark=vec3(.085,.060,.045);
      vec3 alb=trunk>.5?bark:foliage;
      float ao=trunk>.5?.8:clamp(.25+.75*tip,0.,1.);
      vec3 amb=ambientAt(Nn);
      vec3 col=alb*(light*ao+amb*(.7+.3*ao));
      float back=pow(max(dot(-Vv,u_sunDir),0.),2.5)*dayAmt();
      col+=vec3(1.,.55,.22)*back*(trunk>.5?0.:.20)*tip*(.4+.6*ao)*(1.-smoothstep(60.,500.,dist)*.5);
      outColor=vec4(applyFog(col,P),1.);`
  };

  // ---------------- 草 ----------------
  const GRASS = {
    vertex: `
      { vec3 sway=windSway(wp.xyz,a_color.g,u_swayAmp); wp.xyz+=sway; }`,
    fragment: `
      vec3 P=v_world; float t=v_color.g; float dry=v_color.r;
      vec3 base=vec3(.045,.070,.032), mid=mix(vec3(.12,.17,.06),vec3(.22,.20,.08),clamp(dry-.8,0.,1.)), tipc=mix(vec3(.24,.28,.11),vec3(.36,.31,.14),clamp(dry-.8,0.,1.));
      vec3 alb=mix(mix(base,mid,smoothstep(0.,.5,t)),tipc,smoothstep(.5,1.,t));
      vec3 Nn=normalize(v_normal); if(!gl_FrontFacing) Nn=-Nn;
      vec3 Vv=normalize(u_cam-P);
      vec3 amb=ambientAt(vec3(Nn.x*.4,1.,Nn.z*.4));
      vec3 col=alb*(light*.55+amb*(.55+.45*t));
      float back=pow(max(dot(-Vv,u_sunDir),0.),2.)*dayAmt();
      col+=vec3(1.,.62,.28)*back*.42*t*t;
      outColor=vec4(applyFog(col,P),1.);`
  };

  // ---------------- 岩 ----------------
  const ROCK = {
    fragment: `
      vec3 P=v_world; vec3 Nn=normalize(v_normal); if(!gl_FrontFacing) Nn=-Nn;
      vec3 Vv=normalize(u_cam-P); float dist=length(P-u_cam);
      float df=1.-smoothstep(30.,200.,dist);
      { vec3 pp=P*3.4; float e=.10, b0=vn3(pp); Nn=normalize(Nn+vec3(b0-vn3(pp+vec3(e,0.,0.)),b0-vn3(pp+vec3(0.,e,0.)),b0-vn3(pp+vec3(0.,0.,e)))*(3.2*df+.4));
        vec3 pq=P*11.; float c0=vn3(pq); Nn=normalize(Nn+vec3(c0-vn3(pq+vec3(e,0.,0.)),c0-vn3(pq+vec3(0.,e,0.)),c0-vn3(pq+vec3(0.,0.,e)))*(1.6*df)); }
      float n=vn3(P*1.9), n2=vn3(P*6.5), n3=vn3(P*22.);
      vec3 rock=mix(vec3(.31,.305,.30),vec3(.40,.32,.25),vn3(P*.7+3.));
      rock*=.70+.50*n; rock*=.88+.24*mix(.5,n2,df)+.12*mix(.5,n3,df);
      float lich=smoothstep(.62,.78,vn3(P*3.4+9.))*df;
      rock=mix(rock,vec3(.42,.46,.34),lich*.55);
      float up=clamp(Nn.y,0.,1.);
      float mossN=smoothstep(.30,.55,vn3(P*1.5+7.)+up*.40-.12);
      vec3 moss=mix(vec3(.080,.125,.045),vec3(.17,.21,.07),vn3(P*5.));
      float crack=smoothstep(.035,.0,abs(vn3(P*2.6+2.)-.5))*df;
      vec3 alb=mix(rock,moss,mossN*smoothstep(.30,.75,up)); alb*=1.-.55*crack;
      float wet=1.-smoothstep(.0,.8,P.y);
      alb*=mix(1.,.5,wet);
      vec3 amb=ambientAt(Nn);
      vec3 col=alb*(light+amb);
      col+=spec*(.10+.9*wet)*u_specGain;
      float nv=max(dot(Nn,Vv),0.);
      float rim=pow(1.-nv,2.6)*clamp(dot(Nn,u_sunDir)+.30,0.,1.)*dayAmt();
      col+=u_sunCol*rim*.10;
      outColor=vec4(applyFog(col,P),1.);`
  };

  root.Shaders = { HM, FCOMMON, VCOMMON, SKY, WATER, TERRAIN, TREE, GRASS, ROCK };
})(window);
