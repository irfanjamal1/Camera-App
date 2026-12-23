import{a as Y,b as K,d as V,e as Q,f as X,g as O,h as Z,i as J,j as tt,k as et,l as st,m as ot}from"./chunk-2WMFSR3C.js";import{a as B,c as $,f as j,g as H}from"./chunk-6ZGCT7MK.js";import{a as it}from"./chunk-3MVIJ3A7.js";import"./chunk-UKQAVBBY.js";import"./chunk-476ZUILE.js";var ct="const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);",U=`
uniform float u_seed;
float dither() { vec3 q = fract(vec3(gl_FragCoord.xyx + u_seed * vec3(7.13, 3.71, 7.13)) * 0.1031); q += dot(q, q.yzx + 33.33); return (fract((q.x + q.y) * q.z) - 0.5) / 255.0; }`,mt=ct+`
uniform sampler2D u_src;
out vec4 o;
void main() { o = vec4(dot(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb, LUMA), 0.0, 0.0, 1.0); }`,pt=ct+`
uniform sampler2D u_src; uniform vec2 u_size;
out vec4 o;
void main() {
  vec3 c = textureLod(u_src, gl_FragCoord.xy * 2.0 / u_size, 0.0).rgb; // mean of 2x2 pixels
  float y = dot(c, LUMA);
  o = vec4((c.b - y) / 1.8556 + 0.50196, (c.r - y) / 1.5748 + 0.50196, 0.0, 1.0);
}`,xt=`
uniform sampler2D u_t;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_t, 0)), p = gl_FragCoord.xy * 2.0;
  o = 0.25 * (textureLod(u_t, (p + vec2(-0.75, -0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, -0.75)) * px, 0.0)
            + textureLod(u_t, (p + vec2(-0.75, 0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, 0.75)) * px, 0.0));
}`,nt=n=>`
#define R ${n}
#define N ${2*n+1}
uniform sampler2D u_new, u_old, u_hint;
uniform float u_scale;  // full-size pixels per pixel of this level
uniform float u_stride; // distance between tiles in full-size pixels
uniform vec2 u_hintUv;  // full-size position -> coordinate in u_hint
uniform float u_known, u_stay;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_new, 0) - 1;
  vec2 centre = gl_FragCoord.xy * u_stride;
  vec2 start = u_known * textureLod(u_hint, centre * u_hintUv, 0.0).xy / u_scale;
  ivec2 base = ivec2(floor(start + 0.5)), c = ivec2(floor(centre / u_scale));
  float cost[N * N];
  for (int i = 0; i < N * N; i++) cost[i] = 0.0;
  for (int y = -4; y < 4; y++) {
    for (int x = -4; x < 4; x++) {
      ivec2 p = clamp(c + ivec2(x, y), ivec2(0), last);
      float r = texelFetch(u_new, p, 0).r;
      for (int i = 0; i < N * N; i++) {
        float d = texelFetch(u_old, clamp(p + base + ivec2(i % N - R, i / N - R), ivec2(0), last), 0).r - r;
        cost[i] += min(d * d, 0.02);
      }
    }
  }
  float low = 1e9;
  int best = 0;
  for (int i = 0; i < N * N; i++) {
    vec2 d = vec2(base + ivec2(i % N - R, i / N - R)) - start;
    cost[i] = cost[i] / 64.0 + u_stay * dot(d, d); // without texture, trust the coarser level
    if (cost[i] < low) { low = cost[i]; best = i; }
  }
  int bx = best % N, by = best / N;
  vec2 sub = vec2(0.0);
  if (bx > 0 && by > 0 && bx < N - 1 && by < N - 1) {
    // around its minimum the squared difference is a paraboloid: solve for the exact position
    float l = cost[best - 1], r = cost[best + 1], u = cost[best - N], d = cost[best + N];
    float fxy = (cost[best + N + 1] - cost[best - N + 1] - cost[best + N - 1] + cost[best - N - 1]) * 0.25;
    float fxx = l - 2.0 * low + r, fyy = u - 2.0 * low + d, fx = (r - l) * 0.5, fy = (d - u) * 0.5;
    float det = fxx * fyy - fxy * fxy;
    if (det > 1e-12 && fxx > 0.0 && fyy > 0.0) sub = clamp(-vec2(fyy * fx - fxy * fy, fxx * fy - fxy * fx) / det, -0.6, 0.6);
  }
  o = vec4((vec2(base + ivec2(bx - R, by - R)) + sub) * u_scale, 0.0, 1.0);
}`,_t=`
uniform sampler2D u_new, u_old, u_hint;
uniform float u_scale, u_stride, u_calm, u_soft;
uniform vec2 u_hintUv, u_hintStep;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_new, 0)), centre = gl_FragCoord.xy * u_stride, c = floor(centre / u_scale) + 0.5, d0 = vec2(0.0);
  float low = 1e9;
  for (int k = 0; k < 6; k++) {
    vec2 at = k == 0 ? vec2(0.0) : k < 5 ? vec2(k == 1 || k == 3 ? -0.75 : 0.75, k < 3 ? -0.75 : 0.75) : vec2(0.0);
    vec2 v = k == 5 ? vec2(0.0) : textureLod(u_hint, centre * u_hintUv + at * u_hintStep, 0.0).xy / u_scale;
    float s = 0.0;
    for (int i = 0; i < 32; i++) {
      vec2 p = c + vec2(float(i % 4) * 4.0 - 7.0 + float((i / 4) % 2) * 2.0, float(i / 4) * 2.0 - 7.0);
      s += min(abs(textureLod(u_old, (p + v) * px, 0.0).r - textureLod(u_new, p * px, 0.0).r), 0.1);
    }
    s = s * (k == 0 ? 0.9 : 1.0) + (k == 0 ? 0.0 : 0.02); // in doubt the smooth field
    if (s < low) { low = s; d0 = v; }
  }
  vec2 d = d0;
  float sure = 0.0;
  for (int round = 0; round < 3; round++) {
    vec3 m = vec3(u_calm, 0.0, u_calm);
    vec2 r = vec2(0.0);
    for (int i = 0; i < 64; i++) {
      int y = i / 8;
      vec2 p = c + vec2(float(i % 8) * 3.0 - 11.25 + float(y % 2) * 1.5, float(y) * 3.0 - 10.5), q = p + d;
      vec2 g = 0.5 * vec2(textureLod(u_old, (q + vec2(1.0, 0.0)) * px, 0.0).r - textureLod(u_old, (q - vec2(1.0, 0.0)) * px, 0.0).r,
                          textureLod(u_old, (q + vec2(0.0, 1.0)) * px, 0.0).r - textureLod(u_old, (q - vec2(0.0, 1.0)) * px, 0.0).r);
      float t = textureLod(u_old, q * px, 0.0).r - textureLod(u_new, p * px, 0.0).r;
      float w = u_soft / (u_soft + t * t); // what does not move with the tile counts less
      m += w * vec3(g.x * g.x, g.x * g.y, g.y * g.y);
      r += w * g * t;
    }
    float det = m.x * m.z - m.y * m.y, tr = m.x + m.z;
    d -= vec2(m.z * r.x - m.y * r.y, m.x * r.y - m.y * r.x) / max(det, 1e-12);
    d = clamp(d, d0 - 1.5, d0 + 1.5);
    sure = det / max(tr, 1e-9) - 0.5 * u_calm;
  }
  o = vec4(d * u_scale, max(sure, 0.0), 1.0);
}`,T=`
uniform sampler2D u_flow; uniform vec2 u_size, u_flowUv;
vec2 moved(vec2 p) { return p + textureLod(u_flow, p * u_flowUv, 0.0).xy; }`,wt=T+`
uniform sampler2D u_new, u_old;
out vec4 o;
void main() {
  float s = 0.0, n = 0.0;
  for (int i = 0; i < 256; i++) {
    vec2 p = (floor(gl_FragCoord.xy) + (vec2(i % 16, i / 16) + 0.5) / 16.0) * 0.25 * u_size;
    float a = textureLod(u_new, p / u_size, 0.0).r, d = a - textureLod(u_old, moved(p) / u_size, 0.0).r;
    float w = max(0.0, 1.0 - d * d * 400.0) * step(a, 0.97);
    s += w * d; n += w;
  }
  o = vec4(clamp(s / max(n, 32.0), -0.03, 0.03), 0.0, 0.0, 1.0);
}`,vt=T+`
uniform sampler2D u_new, u_old, u_newC, u_oldC, u_drift;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0, q = moved(p) / u_size;
  p /= u_size;
  float a = textureLod(u_new, p, 0.0).r;
  float dy = textureLod(u_old, q, 0.0).r + textureLod(u_drift, p, 0.0).r - a;
  vec2 dc = abs(textureLod(u_oldC, q, 0.0).rg - textureLod(u_newC, p, 0.0).rg);
  o = vec4(0.50196 + 4.0 * dy, 4.0 * abs(dy), 4.0 * max(dc.r, dc.g), a);
}`,gt=`
uniform sampler2D u_diff, u_wide; uniform float u_cell;
out vec4 o;
void main() {
  vec2 b = floor(gl_FragCoord.xy) * u_cell, size = vec2(textureSize(u_diff, 0));
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    vec2 uv = (b + (vec2(i % 4, i / 4) + 0.25) * 0.25 * u_cell) / size;
    vec4 a = textureLod(u_diff, uv, 0.0);
    s += vec4(a.g, abs(textureLod(u_wide, uv, 0.0).r - 0.50196), a.b, a.a);
  }
  s /= 16.0;
  o = vec4(sqrt(s.rgb * 2.0), s.a); // the root gives small differences finer steps
}`,yt=`
uniform sampler2D u_flow; uniform float u_unit;
out vec4 o;
void main() {
  vec4 f = texelFetch(u_flow, ivec2(gl_FragCoord.xy), 0);
  vec2 v = clamp(floor(f.xy / u_unit * 16.0 + 2048.5), 0.0, 4095.0), hi = floor(v / 256.0);
  o = vec4(v - hi * 256.0, hi.x * 16.0 + hi.y, floor(255.0 * f.z / (f.z + 0.02) + 0.5)) / 255.0;
}`,bt=T+`
uniform sampler2D u_diff, u_wide;
uniform vec4 u_sigma[8]; // noise per brightness step: fine, coarse, colour
uniform vec2 u_range; uniform float u_edge;
out vec4 o;
void main() {
  vec2 size = vec2(textureSize(u_diff, 0)), uv = gl_FragCoord.xy / size, px = 1.0 / size;
  // mean over about 4x4 pixels: a single noisy one proves nothing
  vec4 a = 0.25 * (textureLod(u_diff, uv + px * vec2(-1.0, -0.5), 0.0) + textureLod(u_diff, uv + px * vec2(0.5, -1.0), 0.0)
                 + textureLod(u_diff, uv + px * vec2(1.0, 0.5), 0.0) + textureLod(u_diff, uv + px * vec2(-0.5, 1.0), 0.0));
  vec4 b = textureLod(u_wide, uv, 0.0);
  float k = clamp(a.a * 8.0 - 0.5, 0.0, 7.0);
  int i = int(k);
  vec4 s = mix(u_sigma[i], u_sigma[min(i + 1, 7)], fract(k));
  // A small misalignment on an edge is not motion: allow for it.
  float gx = textureLod(u_diff, uv + vec2(px.x, 0.0), 0.0).a - textureLod(u_diff, uv - vec2(px.x, 0.0), 0.0).a;
  float gy = textureLod(u_diff, uv + vec2(0.0, px.y), 0.0).a - textureLod(u_diff, uv - vec2(0.0, px.y), 0.0).a;
  float edge = u_edge * (gx * gx + gy * gy);
  vec3 d = 0.25 * vec3(a.g, abs(b.r - 0.50196), b.b);
  vec3 n = d / sqrt(s.xyz * s.xyz + edge * vec3(1.0, 0.0625, 0.0625));
  vec2 q = moved(gl_FragCoord.xy * 2.0);
  float inside = step(1.0, min(min(q.x, q.y), min(u_size.x - q.x, u_size.y - q.y)));
  o = vec4((1.0 - smoothstep(u_range.x, u_range.y, max(n.x, max(n.y, n.z)))) * inside, 0.0, 0.0, 1.0);
}`,Mt=T+`
uniform sampler2D u_trust, u_count; uniform float u_most, u_first;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_trust, 0) - 1;
  float m = 1.0;
  for (int i = 0; i < 9; i++) m = min(m, texelFetch(u_trust, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).r); // the rim of a moving thing is left out as well
  float n = 32.0 * textureLod(u_count, moved(gl_FragCoord.xy * 2.0) / u_size, 0.0).r;
  o = vec4((u_first > 0.5 ? 1.0 : 1.0 + m * min(n, u_most - 1.0)) / 32.0, 0.0, 0.0, 1.0);
}`,W=`
vec4 cubic(sampler2D t, vec2 p, vec2 size, float a) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = a * f * (1.0 + f * (f - 2.0)), w1 = 1.0 + f * f * ((a + 2.0) * f - (a + 3.0)), w3 = a * f * f * (1.0 - f), w2 = 1.0 - w0 - w1 - w3;
  vec2 w = w1 + w2, l = (c - 1.0) / size, m = (c + w2 / w) / size, r = (c + 2.0) / size;
  vec4 e = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
  float k = w.x * w.y;
  return (textureLod(t, m, 0.0) * k + textureLod(t, vec2(m.x, l.y), 0.0) * e.x + textureLod(t, vec2(l.x, m.y), 0.0) * e.y
        + textureLod(t, vec2(r.x, m.y), 0.0) * e.z + textureLod(t, vec2(m.x, r.y), 0.0) * e.w) / (k + e.x + e.y + e.z + e.w);
}`,zt=T+W+U+`
uniform sampler2D u_new, u_old, u_count, u_drift; uniform float u_most, u_sharp;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float n = min(32.0 * textureLod(u_count, p / u_size, 0.0).r, u_most), y = texelFetch(u_new, ivec2(p), 0).r;
  if (n > 1.01) y += (1.0 - 1.0 / n) * (cubic(u_old, moved(p), u_size, u_sharp).r + textureLod(u_drift, p / u_size, 0.0).r - y);
  o = vec4(y + dither(), 0.0, 0.0, 1.0);
}`,kt=T+W+U+`
uniform sampler2D u_new, u_old, u_count; uniform float u_most;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  float n = min(32.0 * textureLod(u_count, p / u_size, 0.0).r, u_most);
  vec2 c = texelFetch(u_new, ivec2(gl_FragCoord.xy), 0).rg;
  if (n > 1.01) c += (1.0 - 1.0 / n) * (cubic(u_old, moved(p) * 0.5, u_size * 0.5, -0.5).rg - c);
  o = vec4(c + dither(), n / 32.0, 1.0);
}`,Lt=W+U+`
uniform sampler2D u_y, u_c;
uniform vec2 u_size;
uniform vec3 u_vx, u_vy; // output pixel -> input pixel, from the middle of the picture
uniform vec4 u_noise[8];
uniform float u_boost, u_limit, u_rest;
uniform vec4 u_tone; // black point, gain, lift of the shadows, 1: use them
out vec4 o;
void main() {
  vec3 q = vec3(gl_FragCoord.x - 0.5 * u_size.x, 0.5 * u_size.y - gl_FragCoord.y, 1.0);
  vec2 p = vec2(dot(u_vx, q), dot(u_vy, q)) + 0.5 * u_size, px = 1.0 / u_size;
  float y = cubic(u_y, p, u_size, -0.5).r;
  float low = 0.25 * (textureLod(u_y, (p + vec2(-1.5, -0.5)) * px, 0.0).r + textureLod(u_y, (p + vec2(0.5, -1.5)) * px, 0.0).r
                    + textureLod(u_y, (p + vec2(1.5, 0.5)) * px, 0.0).r + textureLod(u_y, (p + vec2(-0.5, 1.5)) * px, 0.0).r);
  vec4 c = cubic(u_c, p * 0.5, u_size * 0.5, -0.5);
  // What is left of the noise here: less, the more frames were averaged. Detail counts as such once it rises above that.
  float k = clamp(low * 8.0 - 0.5, 0.0, 7.0);
  int i = int(k);
  float s = mix(u_noise[i].x, u_noise[min(i + 1, 7)].x, fract(k));
  float d = y - low, e = d * d / (d * d + s * s / max(32.0 * c.b, 1.0)), r = d / u_limit;
  float raw = max(low + d * (mix(u_rest, 1.0, e) + u_boost * e * e / (1.0 + r * r)), 0.0);
  // black point with a soft toe, light in the middle and the shadows, a soft shoulder instead of clipping
  float z = raw;
  if (u_tone.w > 0.5) {
    z = raw * raw * (1.0 + u_tone.x) / (raw + u_tone.x + 1e-5);
    float b = min(1.0, z * u_tone.y);
    float top = u_tone.y * (1.0 + u_tone.z * (1.0 - b) * (1.0 - b) * (1.0 - b));
    z *= top;
    if (z > 0.86 && top > 1.0) { float t = min((z - 0.86) / (top - 0.86), 1.0), s = (top - 0.86) / 0.14; z = 0.86 + 0.14 * t * s / (1.0 + (s - 1.0) * t); } // white stays white
  }
  vec2 h = (c.rg - 0.50196) * mix(1.0, z / max(raw, 1e-3), 0.85); // colour goes along, so the hue stays
  o = vec4(vec3(z + 1.5748 * h.y, z - 0.18733 * h.x - 0.46813 * h.y, z + 1.8556 * h.x) + dither(), 1.0);
}`,k=n=>n+1>>1,A=class{constructor(t,e,s,i={}){this.g=t,this.w=e,this.h=s,this.o={most:8,mostC:16,sharp:-.6,range:[2.5,4.5],edge:.0036,stay:2e-5,boost:.5,limit:.05,rest:.5,...i};let a={splitY:mt,splitC:pt,down:xt,search4:nt(5),search3:nt(2),refine:_t,drift:wt,diff:vt,stats:gt,pack:yt,trust:bt,count:Mt,blendY:zt,blendC:kt,show:Lt};this.p={};for(let c in a)this.p[c]=t.compile("video."+c,a[c]);this.fine=Math.max(1,Math.ceil(Math.log2(Math.max(e,s)/1920))+1),this.tile=8<<this.fine,this.gridW=Math.ceil(e/this.tile),this.gridH=Math.ceil(s/this.tile),this.old=null,this.n=0,this.sigma=null}pyramid(t){let{g:e,p:s}=this,i=[t];for(let a=1;a<=this.fine+3;a++){let c=e.texture(k(i[a-1].w),k(i[a-1].h),"r8");e.pass(s.down,c,{u_t:i[a-1]}),i.push(c)}return i}motion(t,e){let{g:s,p:i,w:a,h:c,fine:r}=this,u=null,p=d=>s.texture(Math.ceil(a/d),Math.ceil(c/d),"rgba16f");for(let[d,o,g]of[[r+3,4,"search4"],[r+2,4,"search3"]]){let x=1<<d,_=o*x,y=p(_);s.pass(i[g],y,{u_new:t[d],u_old:e[d],u_hint:u||rt(this),u_scale:x,u_stride:_,u_hintUv:u?[1/(u.w*u.s),1/(u.h*u.s)]:[0,0],u_known:u?1:0,u_stay:this.o.stay}),s.free(u),u=Object.assign(y,{s:_})}let h=p(this.tile),l=this.sigma?this.sigma[3][0]:.01;return s.pass(i.refine,h,{u_new:t[r],u_old:e[r],u_hint:u,u_scale:1<<r,u_stride:this.tile,u_hintUv:[1/(u.w*u.s),1/(u.h*u.s)],u_hintStep:[1/u.w,1/u.h],u_calm:.001+24*l*l,u_soft:9*l*l+4e-4}),s.free(u),h}push(t){let{g:e,p:s,w:i,h:a,o:c}=this,r=[i,a],u=e.upload(t,i,a),p=e.texture(i,a,"r8"),h=e.texture(k(i),k(a),"rgba8");e.pass(s.splitY,p,{u_src:u}),e.pass(s.splitC,h,{u_src:u,u_size:r});let l=this.old;if(this.n++,!l){let M=e.texture(k(i),k(a),"r8");return e.pass(s.count,M,{u_trust:at(this),u_count:at(this),u_flow:rt(this),u_size:r,u_flowUv:[0,0],u_most:1,u_first:1}),this.old={y:this.pyramid(p),c:h,count:M},{y:p,c:h,flow:null,stats:null}}let d=this.pyramid(p),o=this.motion(d,l.y),g={u_flow:o,u_size:r,u_flowUv:[1/(o.w*this.tile),1/(o.h*this.tile)]},x=e.texture(4,4,"rgba16f");e.pass(s.drift,x,{...g,u_new:d[1],u_old:l.y[1]});let _=e.texture(k(i),k(a),"rgba8");e.pass(s.diff,_,{...g,u_new:d[1],u_old:l.y[1],u_newC:h,u_oldC:l.c,u_drift:x});let y=e.texture(k(_.w),k(_.h),"rgba8");e.pass(s.down,y,{u_t:_});let w=e.texture(this.gridW,this.gridH,"rgba8",!0);e.pass(s.stats,w,{u_diff:_,u_wide:y,u_cell:this.tile/2});let f=e.texture(this.gridW,this.gridH,"rgba8",!0);e.pass(s.pack,f,{u_flow:o,u_unit:this.tile/16});let m=e.texture(k(i),k(a),"r8");e.pass(s.trust,m,{...g,u_diff:_,u_wide:y,u_sigma:(this.sigma||R).flat(),u_range:c.range,u_edge:c.edge});let b=e.texture(k(i),k(a),"r8");e.pass(s.count,b,{...g,u_trust:m,u_count:l.count,u_most:Math.max(c.most,c.mostC),u_first:0});let z=e.texture(i,a,"r8");e.pass(s.blendY,z,{...g,u_new:p,u_old:l.y[0],u_count:b,u_drift:x,u_most:c.most,u_sharp:c.sharp,u_seed:this.n%61});let v=e.texture(k(i),k(a),"rgba8");return e.pass(s.blendC,v,{...g,u_new:h,u_old:l.c,u_count:b,u_most:c.mostC,u_seed:(this.n+30)%61}),e.free(...d,h,o,x,_,y,m,...l.y.slice(1),l.count),this.old={y:this.pyramid(z),c:v,count:b},{y:z,c:v,flow:f,stats:w}}show(t,e,s=Ft){let{o:i,w:a,h:c}=this;this.g.pass(this.p.show,null,{u_y:t.y,u_c:t.c,u_size:[a,c],u_vx:[e.a,-e.b,e.x],u_vy:[e.b,e.a,e.y],u_noise:(this.sigma||R).flat(),u_boost:i.boost,u_limit:i.limit,u_rest:i.rest,u_tone:s,u_seed:this.n%61})}learn(t){let e=Nt(t),s=this.sigma;this.sigma=s?s.map((i,a)=>i.map((c,r)=>c+.15*(e[a][r]-c))):e}},Ft=[0,1,0,0],R=Array.from({length:8},()=>[.012,.008,.01,0]),rt=n=>n.zero=n.zero||n.g.texture(1,1,"rgba16f"),at=n=>n.none=n.none||n.g.texture(1,1,"r8");function Nt(n){let t=Array.from({length:8},()=>[[],[],[]]);for(let a=0;a<n.length;a+=4){let c=n[a+3];if(!(c<3||c>250))for(let r=0;r<3;r++)t[c*8>>8][r].push(n[a+r])}let e=[.0015,8e-4,.001],s=[.024,.012,.055],i=t.map(a=>a.map((c,r)=>{if(c.length<24)return NaN;c.sort((p,h)=>p-h);let u=c[Math.floor(c.length*.3)]/255;return Math.min(s[r],Math.max(e[r],u*u/8*1.08))}));for(let a=0;a<3;a++){let c=i.map((r,u)=>[u,r[a]]).filter(r=>Number.isFinite(r[1]));i.forEach((r,u)=>{Number.isFinite(r[a])||(r[a]=c.length?c.reduce((p,h)=>Math.abs(h[0]-u)<Math.abs(p[0]-u)?h:p)[1]:R[0][a])})}return i.forEach(a=>a[3]=0),i}function ut(n,t){let{gridW:e,gridH:s,tile:i,w:a,h:c}=t,r=e*s,u={n:r,x:new Float32Array(r),y:new Float32Array(r),dx:new Float32Array(r),dy:new Float32Array(r),w:new Float32Array(r)},p=i/16/16;for(let h=0,l=0;h<s;h++)for(let d=0;d<e;d++,l++){let o=l*4;u.x[l]=(d+.5)*i-a/2,u.y[l]=(h+.5)*i-c/2,u.dx[l]=(n[o]+256*(n[o+2]>>4)-2048)*p,u.dy[l]=(n[o+1]+256*(n[o+2]&15)-2048)*p,u.w[l]=h&&d&&(h+1)*i<c&&(d+1)*i<a?n[o+3]/255:0}return u}var N={a:1,b:0,x:0,y:0},G=(n,t)=>({a:n.a*t.a-n.b*t.b,b:n.b*t.a+n.a*t.b,x:n.a*t.x-n.b*t.y+n.x,y:n.b*t.x+n.a*t.y+n.y});function Ct(n){let t=n.a*n.a+n.b*n.b,e=n.a/t,s=-n.b/t;return{a:e,b:s,x:-(e*n.x-s*n.y),y:-(s*n.x+e*n.y)}}function dt(n,t=[N],e=.6){let s=0;for(let a=0;a<n.n;a++)s+=n.w[a];if(!(s>0))return{m:N,share:0,spread:0};let i=null;for(let a of[St(n),...t]){let c=a,r=0;for(let u of[8,4,2,1,1,1]){let p=(e*u)**2,h=Et(n,c,p);if(!h)break;c=h.m,r=h.sum}(!i||r>i.sum*1.05)&&(i={m:c,sum:r})}return{m:i.m,share:i.sum/s}}function Et(n,t,e){let s=0,i=0,a=0,c=0,r=0,u=0,p=0,h=0,l=0;for(let f=0;f<n.n;f++){if(!n.w[f])continue;let m=n.x[f],b=n.y[f],z=m+n.dx[f],v=b+n.dy[f],M=t.a*m-t.b*b+t.x-z,L=t.b*m+t.a*b+t.y-v,C=e/(e+M*M+L*L),F=n.w[f]*C*C;l+=F,s+=F,i+=F*m,a+=F*b,c+=F*z,r+=F*v,u+=F*(m*m+b*b),p+=F*(m*z+b*v),h+=F*(m*v-b*z)}if(!(s>1e-6))return null;let d=i/s,o=a/s,g=c/s,x=r/s,_=u/s-d*d-o*o;if(!(_>1))return{m:{a:1,b:0,x:g-d,y:x-o},sum:l};let y=(p/s-d*g-o*x)/_,w=(h/s-d*x+o*g)/_;return{m:{a:y,b:w,x:g-y*d+w*o,y:x-w*d-y*o},sum:l}}function St(n){let t=[],e=[];for(let s=0;s<n.n;s++)n.w[s]&&(t.push(n.dx[s]),e.push(n.dy[s]));return t.sort((s,i)=>s-i),e.sort((s,i)=>s-i),{a:1,b:0,x:t[t.length>>1],y:e[e.length>>1]}}function Tt(n,t,e,s,i=1,{speed:a=.01,pull:c=3e-5}={}){let r=n.length,u=new Float64Array(r).fill(c),p=new Float64Array(r),h=new Float64Array(r),l=new Float64Array(r);for(let x=0;x<r;x++)l[x]=c*n[x];let d=(x,_,y)=>{if(!(x-_.length+1<0&&!s)){for(let w=0;w<_.length;w++)if(!(x-w<0))for(let f=0;f<_.length;f++){let m=y*_[w]*_[f];x-f<0?l[x-w]-=m*s[f-x-1]:w===f?u[x-w]+=m:f===w+1?p[x-w]+=m:f===w+2&&(h[x-w]+=m)}}};for(let x=0;x<r;x++){let _=e[x],y=x?e[x-1]:i;d(x,[1/_,-1/_],a),d(x,[2/(_*(_+y)),-2/(_*y),2/(y*(_+y))],1)}let o=new Int8Array(r),g=null;for(let x=0;x<40;x++){g=At(u,p,h,l,o,n,t);let _=0,y=-1,w=0,f=!1;for(let m=0;m<r;m++){let b=0,z=0;o[m]?(z=-o[m]*(l[m]-(u[m]*g[m]+(m?p[m]*g[m-1]:0)+(m>1?h[m]*g[m-2]:0)+(m+1<r?p[m+1]*g[m+1]:0)+(m+2<r?h[m+2]*g[m+2]:0))),b=z>1e-12?0:o[m]):(z=Math.abs(g[m]-n[m])-t[m],b=z>1e-9?Math.sign(g[m]-n[m]):0),b!==o[m]&&(x<6?(o[m]=b,f=!0):z>_&&(_=z,y=m,w=b))}if(y>=0&&(o[y]=w,f=!0),!f)break}return g.map((x,_)=>Math.min(n[_]+t[_],Math.max(n[_]-t[_],x)))}function At(n,t,e,s,i,a,c){let r=n.length,u=new Float64Array(r),p=new Float64Array(r),h=new Float64Array(r),l=new Float64Array(r),d=o=>a[o]+i[o]*c[o];for(let o=0;o<r;o++){let g=s[o],x=o?t[o]:0,_=o>1?e[o]:0,y=n[o];i[o]?(g=d(o),y=1,x=_=0):(x&&i[o-1]&&(g-=x*d(o-1),x=0),_&&i[o-2]&&(g-=_*d(o-2),_=0),o+1<r&&i[o+1]&&(g-=t[o+1]*d(o+1)),o+2<r&&i[o+2]&&(g-=e[o+2]*d(o+2))),h[o]=o>1?_/u[o-2]:0,p[o]=o?(x-(o>1?h[o]*u[o-2]*p[o-1]:0))/u[o-1]:0,u[o]=y-(o?p[o]*p[o]*u[o-1]:0)-(o>1?h[o]*h[o]*u[o-2]:0),l[o]=g-(o?p[o]*l[o-1]:0)-(o>1?h[o]*l[o-2]:0)}for(let o=0;o<r;o++)l[o]/=u[o];for(let o=r-1;o>=0;o--)l[o]-=(o+1<r?p[o+1]*l[o+1]:0)+(o+2<r?h[o+2]*l[o+2]:0);return l}var It=1.05,ht=({zoom:n,speed:t},e,s)=>{let i=Math.min(.0012,Math.max(-1e-4,(e-n)/15)),a=t+Math.min(5e-5*s,Math.max(-5e-5*s,i-t));return{zoom:n+a*s,speed:a}},I=class{constructor(t,e,{look:s=15,crop:i=.1,turn:a=.02,base:c=It}={}){Object.assign(this,{w:t,h:e,look:s,turn:a,base:c,most:1/(1-i)}),this.m=[],this.step=[],this.far=[],this.done=0,this.ended=!1,this.crop=null,this.past=null}add(t,e=1){let s=Math.max(Math.abs((t.a-1)*this.w)+Math.abs(t.b*this.h)+2*Math.abs(t.x),Math.abs((t.a-1)*this.h)+Math.abs(t.b*this.w)+2*Math.abs(t.y))/2;this.far.push(s),this.far.length>9&&this.far.shift();let i=this.far.slice().sort((c,r)=>c-r)[this.far.length>>1],a=.1*Math.max(1,this.h/1080);this.m.push(this.m.length&&(s>5*a||s>a&&i>a)?t:N),this.step.push(Math.min(6,Math.max(.3,e)))}next(){let t=this.done,e=Math.min(this.look+1,this.m.length-t);if(e<1||e<=this.look&&!this.ended)return null;this.done++;let{w:s,h:i}=this,a=t?Ct(this.m[t]):N,c=this.past&&this.past.map(v=>lt(G(a,v))),r=[];for(let v=0,M=N;v<e;v++)r.push(lt(M=v?G(M,this.m[t+v]):M));let u=this.step.slice(t,t+e),p=(v,M)=>Tt(r.map(L=>L[v]),M,u,c&&c.map(L=>L[v]),t?this.step[t-1]:1),h=this.crop,l=r.map((v,M)=>h?Math.min(this.most,(h=ht(h,this.most+.02,u[M])).zoom):this.most),d=Math.min(s,i)/Math.max(s,i),o=p("turn",l.map(v=>Math.min(this.turn,.8*(v-1)*d))),g=p("size",l.map(v=>Math.min(.015,.2*(v-1)))),x=r.map((v,M)=>{let L=Math.cos(o[M]-v.turn),C=Math.abs(Math.sin(o[M]-v.turn)),F=Math.exp(g[M]-v.size)/2;return{x:F*(L*s+C*i),y:F*(C*s+L*i)}}),_=(v,M,L,C)=>Math.max(0,C/2-x[v][L]/M),y=p("x",r.map((v,M)=>_(M,l[M],"x",s)*Math.exp(v.size))),w=p("y",r.map((v,M)=>_(M,l[M],"y",i)*Math.exp(v.size))),f=1;r.forEach((v,M)=>{let L=Math.exp(-v.size);f=Math.max(f,x[M].x/(s/2-Math.abs(y[M]-v.x)*L),x[M].y/(i/2-Math.abs(w[M]-v.y)*L))}),f>1.0002&&(f=Math.max(this.base,1+(f-1)*1.25,this.guess(t,e))),this.crop=this.crop?ht(this.crop,Math.min(this.most,f),u[0]):{zoom:f,speed:0},f=this.crop.zoom=Math.min(this.most,Math.max(1,this.crop.zoom));let m=(v,M)=>Math.min(M,Math.max(-M,v)),b=ft({turn:o[0],size:g[0],x:m(y[0],_(0,f,"x",s)),y:m(w[0],_(0,f,"y",i))}),z=this.past?G(a,this.past[0]):ft({turn:2*o[0]-(o[1]||0),size:2*g[0]-(g[1]||0),x:2*y[0]-(y[1]||0),y:2*w[0]-(w[1]||0)});return this.past=[b,z],f<1.0002?{...N,zoom:1}:{a:b.a/f,b:b.b/f,x:b.x,y:b.y,zoom:f}}guess(t,e){let s=Math.max(1,t),i=t+e-s>>1;return i<3?1:Math.min(this.unrest(s,i),this.unrest(s+i,i))}unrest(t,e){let s=1;for(let[i,a]of[[this.w,c=>c.x],[this.h,c=>c.y],[this.h,c=>c.b*this.w/2]]){let c=0,r=0;for(let p=t;p<t+e;p++){let h=a(this.m[p])/this.step[p];c+=h,r+=h*h}let u=34*Math.sqrt(Math.max(0,r/e-(c/e)**2));s+=1/Math.max(.5,1-u/i)-1}return s}},lt=n=>({turn:Math.atan2(n.b,n.a),size:Math.log(n.a*n.a+n.b*n.b)/2,x:n.x,y:n.y}),ft=n=>({a:Math.exp(n.size)*Math.cos(n.turn),b:Math.exp(n.size)*Math.sin(n.turn),x:n.x,y:n.y});function Dt(n){let t=new Float32Array(n.length/4);for(let l=0;l<t.length;l++)t[l]=n[l*4+3]/255;t.sort();let e=t.length,s=Math.min(.03,Math.max(0,t[Math.floor(.004*e)]-.02)),i=l=>l*l*(1+s)/(l+s+1e-5),a=l=>i(t[Math.min(e-1,Math.floor(l*e))]),c=0;for(let l=0;l<e;l++)c+=i(t[l])/e;let r=.5*(c+a(.5)),u=.92/Math.max(a(.99),.05),p=Math.max(1,Math.min(1.35,1+(Math.min(u,.4/Math.max(r,.01))-1)*.8)),h=Math.max(0,1-a(.1)*p/.3);return[s,Math.log2(p),.32*(.35+.65*h)]}var D=class{constructor(t){this.look=t,this.list=[],this.now=null}add(t){this.list.push(t?Dt(t):null)}at(t,e=1/30){let s=[0,0,0],i=0;for(let u=t;u<=t+this.look&&u<this.list.length;u++)this.list[u]&&(this.list[u].forEach((p,h)=>s[h]+=p),i++);if(i){let u=s.map(h=>h/i),p=this.now?1-Math.exp(-e/.8):1;this.now=this.now?this.now.map((h,l)=>h+p*(u[l]-h)):u}let[a,c,r]=this.now||[0,0,0];return[a,2**c,r,1]}};var E=()=>performance.now(),q=9e4,qt=2,Bt=10,Ot=1e8,Rt=3e3,Ut=21e5,Wt=4e4,Gt=3840*2160,Pt=600*30*1920*1080,S=n=>Object.assign(new Error(n),{code:"refused"}),$t=()=>new DOMException("stopped","AbortError");async function jt(n,{space:t=1/0}={}){let e=await B(n).catch(()=>null),s=e&&e.video;if(!s||!s.n||!s.width)throw S("This kind of video cannot be enhanced.");let i=s.colr&&s.colr.length>15&&s.colr[8]===110?s.colr[14]*256+s.colr[15]:1;if(/^h[ev][vc]1\.[A-C]?2\./.test(s.codec)||i===16||i===18)throw S("HDR videos cannot be enhanced.");let a=s.width&-2,c=s.height&-2,r=st(s),u=r.time.size;if(u<5)throw S("This video is too short to enhance.");if(a*c>Gt)throw S("This video is too large to enhance (4K is the limit).");let p=Pt/(a*c);if(u>p)throw S("This video is too long to enhance. The limit at this size is "+Math.floor(p*r.step/60)+" minutes.");let h=await VideoDecoder.isConfigSupported({codec:s.codec,codedWidth:s.width,codedHeight:s.height,description:s.description}).catch(()=>null);if(!h||!h.supported)throw S("This phone cannot open the picture track of this video.");let l=Math.min(120,1/r.step),d=0;for(let x of s.size)d+=x;let o=r.at[r.at.length-1]+r.step,g=Math.round(Math.min(4e7,Math.max(3e6,a*c*Math.max(24,l)*.2,d*8/o*(s.codec.startsWith("avc")?1:1.5))));if(g*o/8+n.size>t*.9)throw S("Not enough free storage to enhance this video.");return{movie:e,v:s,plan:r,w:a,h:c,fps:l,frames:u,bitrate:g,seconds:o}}async function se(n,t={}){let e=new P(n,await jt(n,t),t);try{return await Y(s=>(e.alive=s,e.run()),Wt,"Enhancing")}finally{e.over=!0,e.close()}}var P=class{constructor(t,e,s){Object.assign(this,e,{blob:t,opt:s}),this.ranks=[...this.plan.time.keys()],this.order=new Map(this.ranks.map((a,c)=>[a,c])),this.at=this.plan.at;let i=Math.max(6,Math.min(Math.round(this.fps/2),24,Math.floor(Ot/(this.w*this.h*2))));this.path=new I(this.w,this.h,{look:i}),this.tone=new D(i),this.motion=N,this.views=[],this.tones=[],this.drawn=new Set,this.stats={read:0,waitDecode:0,waitEncode:0,lost:0,decoderErrors:0,encoderErrors:0,graphicsErrors:0,stalls:0,rests:0,frames:this.frames,look:i,crop:0},this.breath=E()}async run(){let{w:t,h:e,fps:s,stats:i,opt:a}=this,c=E(),r=a.config||await J(t,e,s,a.bitrate||this.bitrate);this.enc=new O(r,i,a);for(let p=0,h=0,l=0;;)try{await this.pass(h);break}catch(d){if(d.name==="AbortError")throw d;let{enc:o}=this,g=this.g&&this.g.lost;if(d.code==="encoder-stall"&&!o.chunks.length&&i.stalls<2){Z(!1),r=await X(t,e,s,r.bitrate,i.stalls++?"realtime":"quality",!0),o.close(),this.enc=new O(r,i,a),h=0;continue}if(d.code==="rest")i.rests++,o.close();else{if(o.chunks.length>l+60&&(p=0),l=o.chunks.length,++p>4||!(g||o.error||d.code==="encoder-stall"||/graphics/.test(d.message)))throw d;o.error||d.code==="encoder-stall"?i.encoderErrors++:i.graphicsErrors++}this.dropGraphics(),await this.awake();let x=o.chunks.length?o.chunks[o.chunks.length-1].ts+500:-1;if(h=this.at.findIndex(_=>_*1e6>x),h<0)break;o.restart()}let u=await this.pack(r);return i.total=E()-c,{blob:u,first:this.first,stats:i}}async pass(t){let{blob:e,v:s,plan:i,opt:a,stats:c,path:r,enc:u}=this;this.openGraphics();let{g:p,filter:h,out:l}=this;await p.ready();let d=[],o=[],g=-1e9,x=async y=>{for(;o.length>y;){let w=o.shift(),[f,m]=await w;h.learn(m),this.sigma=h.sigma,this.measured(dt(ut(f,h),[N,this.motion]).m,m)}},_=async y=>{for(;d.length>y;){let{i:w,y:f,c:m}=d[0];for(let b;(b=this.views.length)<=w;){let z=r.next();if(!z)return;this.views.push(a.steady===!1?{...N,zoom:1}:z),this.tones.push(a.tone===!1?void 0:this.tone.at(b,this.gap(b)))}if(d.shift(),w>=t){h.show({y:f,c:m},this.views[w],this.tones[w]),l.grab(),this.first||(this.first=this.thumb(l.canvas)),this.drawn.add(w);let b=w===t||this.at[w]-g>=qt;b&&(g=this.at[w],u.spill(),u.steer()),u.encode(l.canvas,Math.round(this.at[w]*1e6),Math.round(i.step*1e6),b),c.crop=Math.max(c.crop,1-1/this.views[w].zoom),await u.room(),a.onProgress&&a.onProgress((w+1)/this.frames)}p.free(f,m)}};for await(let{rank:y,frame:w}of K(e,s,i,c,{...a,from:this.ranks[Math.max(0,t-Bt)],again:()=>this.again()})){let f=this.order.get(y);if(f===void 0){w.close();continue}let m;try{if(await this.turn(),p.lost)throw new Error("graphics context lost");m=h.push(w)}finally{w.close()}if(d.push({i:f,y:m.y,c:m.c}),r.m.length+o.length<f)for(await x(0);r.m.length<f;)this.measured(N,null);if(f>=r.m.length+o.length)if(m.flow){let b=Promise.all([p.read(m.flow),p.read(m.stats)]);b.catch(()=>{}),o.push(b)}else this.measured(N,null);p.free(m.flow,m.stats),await x(f<6?0:3),await _(1)}await x(0),r.ended=!0,await _(0),await u.finish()}measured(t,e){this.motion=t,this.path.add(t,this.gap(this.path.m.length)*30),this.tone.add(e)}gap(t){return t?this.at[t]-this.at[t-1]:this.plan.step}async turn(){this.check();let{hold:t}=this.opt,e=E(),s=this.w*this.h>Ut;for(let i;i=t&&t();this.check()){if(s||document.hidden||E()-e>Rt)throw Object.assign(new Error("resting"),{code:"rest"});await i}E()-this.breath>12&&(await new Promise(i=>setTimeout(i,0)),this.breath=E(),this.check())}check(){if(this.over||this.opt.signal&&this.opt.signal.aborted)throw $t();this.alive()}async again(){await new Promise(t=>setTimeout(t,300)),await this.turn()}async awake(){let{hold:t}=this.opt;do this.check(),await new Promise(e=>setTimeout(e,300));while(document.hidden||t&&t())}openGraphics(){this.g&&!this.g.lost&&this.dropGraphics();let t=Object.assign(document.createElement("canvas"),{width:this.w,height:this.h});this.g=new it(t),this.filter=new A(this.g,this.w,this.h,this.opt.filter),this.filter.sigma=this.sigma||null,this.out=V({canvas:t,gl:this.g.gl},this.w,this.h,this.opt.force2d)}dropGraphics(){if(!this.g)return;this.stats.memory=Math.max(this.stats.memory||0,this.g.peak);let t=this.g.gl.getExtension("WEBGL_lose_context");t&&t.loseContext(),this.g.canvas.width=this.g.canvas.height=1,this.out&&(this.out.canvas.width=this.out.canvas.height=1),this.g=this.out=this.filter=null}close(){this.dropGraphics(),this.enc&&this.enc.close()}thumb(t){let e=this.v.matrix?new DataView(this.v.matrix.buffer,this.v.matrix.byteOffset):null,[s,i,a,c]=e?[0,4,12,16].map(d=>Math.sign(e.getInt32(d))):[1,0,0,1],r=Math.min(1,720/Math.max(this.w,this.h)),u=Math.round(this.w*r),p=Math.round(this.h*r),h=Object.assign(document.createElement("canvas"),i?{width:p,height:u}:{width:u,height:p}),l=h.getContext("2d",{alpha:!1});return l.setTransform(s,i,a,c,s+a<0?h.width:0,i+c<0?h.height:0),l.drawImage(t,0,0,u,p),l.getImageData(0,0,1,1),h}async pack(t){let{enc:e,blob:s,movie:i,v:a,w:c,h:r,plan:u,opt:p}=this;e.spill();let h=e.chunks.map(f=>Math.round(f.ts*q/1e6));for(let f=1;f<h.length;f++)if(h[f]<=h[f-1])throw new Error("encoder output is reordered");if(this.drawn.size<this.frames*.9-1)throw new Error("too many pictures cannot be read");if(h.length<this.drawn.size*.98-1)throw new Error("the encoder left out pictures");h[0]=0;let l={type:"video",timescale:q,width:c,height:r,matrix:a.matrix,language:a.language,entry:$({codec:t.codec,width:c,height:r,description:Q(e.config.description),colr:tt(e.config)}),size:e.chunks.map(f=>f.size),key:e.chunks.map(f=>f.key),dur:h.map((f,m)=>m+1<h.length?h[m+1]-f:Math.round(u.step*q)),off:[]},d=i.audio,o=d&&{...H(d,et(p)),off:[]},g=[],x=0,_=0;for(let f=0;f<e.chunks.length;){let m=e.chunks[f].blob;for(;f<e.chunks.length&&e.chunks[f].blob===m;f++)l.off.push(x+e.chunks[f].off);if(g.push(m),x+=m.size,!o)continue;let b=f<e.chunks.length?h[f]/q*d.timescale+d.dts[0]:1/0,z=[];for(;_<d.n&&d.dts[_]<b;){let v=_+1;for(;v<d.n&&d.dts[v]<b&&d.off[v]===d.off[v-1]+d.size[v-1];)v++;let M=d.off[v-1]+d.size[v-1];for(z.push(new Uint8Array(await s.slice(d.off[_],M).arrayBuffer()));_<v;_++)o.off.push(x),x+=d.size[_]}z.length&&g.push(new Blob(z))}let y=j(o?[l,o]:[l],new Blob(g),{created:p.created||i.created||0}),w=await B(y);if(!w.video||w.video.n!==l.size.length||o&&(!w.audio||w.audio.n!==d.n))throw new Error("the new file is not complete");if(!await ot(y))throw new Error("the player does not accept the new file");return y}};export{se as enhance,jt as examine};
