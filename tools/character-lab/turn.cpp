// Rasterize a yawed relief mesh with a depth buffer and moving key light.
// Inputs are 600 x 860 RGBA, with height and surface normals in geometry.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
extern "C" void turn(const unsigned char* src, const float* geom, unsigned char* dst,
                     float angle, float key, float fill) {
    constexpr int w=600, h=860;
    const float c=std::cos(angle), s=std::sin(angle);
    std::vector<float> depth(w*h,-1000);
    for(int y=0;y<h;++y) {
        float previous=0;
        for(int x=0;x<w;++x) {
            int i=y*w+x;
            const float* g=geom+4*i;
            float u=x-300, z=g[0];
            float taper=std::clamp((660-y)/100.f,0.f,1.f);
            float projected=x+taper*(u*(c-1)+z*s);
            float d=z*c-u*s;
            int first=std::lround(previous), last=std::lround(projected);
            previous=projected;
            if(!src[4*i+3] || last<first) continue;
            float nx=g[1]*c+g[3]*s, nz=g[3]*c-g[1]*s;
            float diffuse=std::max(0.f,(nz+key*nx-.4f*g[2])/std::sqrt(1.16f+key*key));
            float light=fill*(.42f+.73f*diffuse);
            for(int a=std::max(0,first);a<=std::min(w-1,last);++a) {
                int j=y*w+a;
                if(depth[j]>d) continue;
                depth[j]=d;
                for(int k=0;k<3;++k)
                    dst[4*j+k]=std::min(255.f,src[4*i+k]*light*(1+.09f*(1-k)*key));
                dst[4*j+3]=src[4*i+3];
            }
        }
    }
}
