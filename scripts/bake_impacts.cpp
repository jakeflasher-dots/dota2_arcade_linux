// Authoring tool for Stamina Lab. Run from addons/stamina_lab, see references/flipbooks/README.md.
// Combine a linear HDR steel pass with an absorbing liquid layer for Source 2 sprites.
// Only the exported PNGs and .mks sheets are inputs to the regular workshop build.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <png.h>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

using namespace std;
namespace fs = std::filesystem;
constexpr int rows = 8, pixels = 256, samples = 3, n = pixels * samples;
constexpr float pi = 3.14159265f;
enum Kind { Guard, Deflect, Cut, Clash, Bleed };
struct Shot {
    const char *name;
    int frames, ms, size;
};
constexpr Shot shots[] = {
    {"guard", 64, 17, pixels}, {"deflect", 128, 9, pixels},   {"cut", 128, 9, pixels},
    {"clash", 128, 8, pixels}, {"bleed", 128, 9, pixels / 2},
};
const fs::path directory = "content/materials/stamina_lab/sequence";
const fs::path gallery = "references/flipbooks";

struct V {
    float x = 0, y = 0, z = 0;
    V operator+(V b) const { return {x + b.x, y + b.y, z + b.z}; }
    V operator-(V b) const { return {x - b.x, y - b.y, z - b.z}; }
    V operator*(float f) const { return {x * f, y * f, z * f}; }
    V &operator+=(V b) { return *this = *this + b; }
};
constexpr V gold{1, .42f, .081f}, steel{.87f, .88f, .86f}, white{1, .972f, .913f};
float sat(float v) {
    return clamp(v, 0.f, 1.f);
}
float sq(float v) {
    return v * v;
}
float ramp(float a, float b, float x) {
    float u = sat((x - a) / (b - a));
    return u * u * (3 - 2 * u);
}
V mix(V a, V b, float t) {
    return a + (b - a) * t;
}
V project(V p) {
    return p * (1.f / (1.f - .26f * p.z));
}
V polar(float a, float r) {
    return {r * cosf(a), r * sinf(a), 0};
}
using Buffer = vector<V>;
using Bytes = vector<unsigned char>;

struct Material {
    png_image info{};
    Bytes raw;
    Material() {
        info.version = PNG_IMAGE_VERSION;
        if (!png_image_begin_read_from_file(&info, (gallery / "strike-material.png").c_str()))
            throw runtime_error(info.message);
        info.format = PNG_FORMAT_RGBA;
        raw.resize(PNG_IMAGE_SIZE(info));
        if (!png_image_finish_read(&info, nullptr, raw.data(), 0, nullptr))
            throw runtime_error(info.message);
    }
    V sample(Kind k, float u, float v) const {
        if (u <= 0 || v <= 0 || u >= 1 || v >= 1)
            return {};
        int x = int((u + (k % 2)) * info.width * .5f), y = int((v + (k / 2)) * info.height * .5f);
        const auto *p = &raw[(y * info.width + x) * 4];
        float a = (p[3] / 255.f) * ramp(0, .045f, min({u, 1 - u, v, 1 - v}));
        return V{sq(p[0] / 255.f), sq(p[1] / 255.f), sq(p[2] / 255.f)} * a;
    }
};

void save(const fs::path &out, const Bytes &data, int w, int h) {
    png_image im{};
    im.version = PNG_IMAGE_VERSION;
    im.format = PNG_FORMAT_RGBA;
    im.width = w;
    im.height = h;
    if (!png_image_write_to_file(&im, out.c_str(), 0, data.data(), 0, nullptr))
        throw runtime_error(out.string() + " " + im.message);
}

// Gaussian transverse profile with head/tail color and subpixel coverage for fine sparks.
struct Light {
    Buffer hdr = Buffer(n * n);
    void streak(V a, V b, float width, V tail, V head) {
        a = project(a);
        b = project(b);
        float ax = (1 + a.x) * n * .5f, ay = (1 + a.y) * n * .5f;
        float dx = (b.x - a.x) * n * .5f, dy = (b.y - a.y) * n * .5f;
        float inv = 1.f / max(.0001f, dx * dx + dy * dy);
        float w = width * n * .5f, ww = w * w + .34f, fall = -1.f / ww;
        float pad = 2.65f * sqrtf(ww), coverage = min(1.f, w / .75f);
        int y1 = min(n - 1, int(ay + max(dy, 0.f) + pad));
        for (int y = max(0, int(ay + min(0.f, dy) - pad)); y <= y1; ++y) {
            float oy = y + .5f - ay;
            float t0 = 0, t1 = 1;
            if (fabsf(dy) > .001f) {
                t0 = sat((oy - pad) / dy);
                t1 = sat((oy + pad) / dy);
                if (t0 > t1)
                    swap(t0, t1);
            }
            int x1 = min(n - 1, int(ax + max(dx * t0, dx * t1) + pad));
            for (int x = max(0, int(ax + min(dx * t0, dx * t1) - pad)); x <= x1; ++x) {
                float ox = x + .5f - ax;
                float t = sat((ox * dx + oy * dy) * inv);
                float e = (sq(ox - t * dx) + sq(oy - t * dy)) * fall;
                if (e > -7.f)
                    hdr[y * n + x] += mix(tail, head, t) * (expf(e) * coverage);
            }
        }
    }
    void glint(V p, float size, V hue, float power, float angle) {
        if (power < .001f)
            return;
        V d = polar(angle, size), s = polar(angle + pi * .5f, size * .25f);
        for (V v : {d, s}) {
            streak(p - v, p, .0028f, hue * (power * .0015f), hue * power);
            streak(p, p + v, .0028f, hue * power, hue * (power * .0015f));
        }
        streak(p, p, size * .048f, white * power, white * power);
    }

    // Optical scatter is baked at two spatial scales. Two separable passes per axis.
    static Buffer scatter(const Buffer &source, int radius) {
        Buffer out = source, tmp(n * n);
        float factor = 1.f / (radius * 2 + 1);
        for (int pass = 0; pass < 4; ++pass) {
            for (int y = 0; y < n; ++y) {
                V sum{};
                for (int x = -radius; x < n; ++x) {
                    if (x + radius < n)
                        sum += out[y * n + x + radius];
                    if (x > radius)
                        sum = sum - out[y * n + x - radius - 1];
                    if (x >= 0)
                        tmp[x * n + y] = sum * factor;
                }
            }
            swap(out, tmp);
        }
        return out;
    }

    Bytes expose() const {
        auto tight = scatter(hdr, 2), haze = scatter(hdr, 6);
        Bytes data(pixels * pixels * 4);
        for (int y = 0; y < pixels; ++y)
            for (int x = 0; x < pixels; ++x) {
                V energy{};
                for (int j = 0; j < samples; ++j)
                    for (int i = 0; i < samples; ++i) {
                        int ix = (y * samples + j) * n + x * samples + i;
                        energy += hdr[ix] + tight[ix] * .18f + haze[ix] * .075f;
                    }
                float border = ramp(5.f, 29.f, min({x, y, pixels - 1 - x, pixels - 1 - y}));
                energy = energy * (border / (samples * samples));
                auto expose = [](float v) { return 1.f - expf(-max(v, 0.f)); };
                V col{expose(energy.x), expose(energy.y), expose(energy.z)};
                float a = powf(max({col.x, col.y, col.z}), .59f);
                if (a < .018f)
                    continue;
                auto *p = &data[4 * (y * pixels + x)];
                int i = 0;
                for (float q : {col.x, col.y, col.z})
                    p[i++] = lroundf(255 * powf(sat(q / a), .4545f));
                p[3] = lroundf(255 * a);
            }
        return data;
    }
};

// Blade edges travel across the contact point. These are inclined 3D strokes,
// not a radial explosion. A thin warm highlight follows a broader steel face.
V path(Kind k, float u) {
    float x = 2 * u - 1;
    if (k == Cut)
        return {.78f * x, -.39f * x + .20f * (1 - x * x) - .12f, .32f * sinf(pi * u) - .14f};
    return {.73f * x, -.48f * x - .16f * (1 - x * x) + .13f, -.33f * sinf(pi * u) + .11f};
}

void scrape(Light &light, Kind k, float t) {
    float course = k == Deflect ? .134f : .098f;
    float span = k == Deflect ? .155f : .09f;
    if (t > course + span)
        return;
    for (int lane = 0; lane < 5; ++lane) {
        for (int j = 0; j < 152; j++) {
            float u = (j + .5f) / 152;
            float age = t - course * (1 - powf(1 - u, .62f));
            if (age < -.009f || age >= span)
                continue;
            float q = sat(age / span);
            float taper = sinf(pi * u);
            float wear = .72f + .19f * sinf(31 * u + lane * 3.1f) + .09f * sinf(179 * u - 7.33f * lane);
            float band = lane == 0 ? 0.f : ((lane + 1) / 2) * (lane % 2 ? 1.f : -1.f);
            V shift = {0, (.004f + .009f * taper + .016f * q) * band + .052f * q * q, 0};
            float width = (lane == 0 ? .0087f : .0034f) * (.38f + taper * (1 - q));
            float energy = taper * wear * sq(1 - q) * (lane == 0 ? 1.9f : .24f);
            V tint = mix(white, steel, q);
            light.streak(path(k, u - .0038f) + shift, path(k, u + .0038f) + shift, width, tint * energy,
                         tint * energy);
        }
    }
}

// Use the contact atlas for fine reflective surface detail only at the instant
// of contact. The light is confined to the width of the moving steel.
void reflection(Light &light, const Material &mat, Kind k, float t) {
    float time = k == Clash ? .235f : .083f;
    if (t >= time || k == Cut)
        return;
    constexpr float origin[][2] = {{.433f, .628f}, {.495f, .524f}, {.50f, .50f}, {.495f, .49f}};
    float power = 1 - ramp(.0f, time, t);
    for (int y = n / 4; y < 3 * n / 4; ++y)
        for (int x = n / 4; x < 3 * n / 4; ++x) {
            float px = (x + .5f) * 2 / n - 1, py = (y + .5f) * 2 / n - 1;
            V a = mat.sample(k, px / .68f + origin[k][0], py / .68f + origin[k][1]);
            float mask = 1 - ramp(.01f, .087f, abs(py + .49f * px));
            light.hdr[y * n + x] +=
                mix(white, gold, k == Guard ? .53f : .12f) * ((a.x + a.y + a.z) * power * mask * .31f);
        }
}

// The crossing follows the contact point as both edges slip under pressure.
// Normalized time is shared by the edge motion and the birth of the filings.
struct Edge {
    V contact;
    float angle;
    V along(float distance) const {
        return contact + polar(angle, distance) + V{0, .047f * sq(distance), .26f * distance};
    }
};

Edge steelEdge(Kind k, float t, int side) {
    if (k == Guard) {
        float slide = ramp(-.02f, .29f, t);
        V p = mix({-.17f, .066f, 0}, {.20f, -.084f, .09f}, slide);
        return {p, -.32f - .17f * slide + .13f * ramp(.22f, .42f, t)};
    }
    float slip = ramp(.01f, .283f, t), release = ramp(.24f, .54f, t);
    V p = mix({-.058f, .045f, 0}, {.093f, -.054f, .1f}, slip);
    p.y += .012f * sinf(84 * t) * (1 - slip);
    p += (side ? V{-.24f, -.105f, .20f} : V{.21f, .18f, -.26f}) * release;
    return {p, side ? .49f + .27f * slip + .22f * release : -.81f + .24f * slip + .32f * release};
}

void steelContact(Light &l, Kind k, float t) {
    const bool crossed = k == Clash;
    const float flash = expf(-t * 13);
    const float grind = 1 - ramp(.12f, crossed ? .335f : .28f, t);
    constexpr V amber{1, .34f, .038f}, silver{.73f, .82f, .91f};
    // Light rolls along each bevel. The back of the reflection spreads out as the steel separates.
    for (int side = 0; side < (crossed ? 2 : 1); ++side) {
        float age = t - side * .022f;
        float hold = 1 - ramp(crossed ? .18f : .115f, crossed ? .54f : .404f, age);
        if (age < 0 || hold <= 0)
            continue;
        Edge blade = steelEdge(k, t, side);
        float extent = (crossed ? .814f : .657f) * (.44f + .56f * ramp(-.032f, .119f, age));
        V normal = polar(blade.angle + pi * .5f, side ? -1 : 1);
        float glint = -.53f + 1.18f * ramp(-.065f, .38f, age);
        const V hue = crossed ? mix(silver, white, side ? .82f : .18f) : V{1, .56f, .148f};
        for (int j = 0; j < 136; ++j) {
            float u = (j + .5f) / 68 - 1;
            float s = u * extent - (side ? -.11f : .098f) * ramp(.08f, .4f, t);
            float taper = powf(1 - sq(u), .92f);
            float polish = .84f + .11f * sinf(34 * s + t * 9) + .05f * sinf(157 * s);
            float spec = expf(-sq((s - glint) / .16f));
            float power = taper * hold * polish * (.68f + 1.44f * spec + .38f * flash);
            float width = (.0065f + .0067f * taper) * (.57f + .43f * hold);
            V a = blade.along(s - extent / 136), b = blade.along(s + extent / 136);
            auto band = [&](float offset, float scale, V color, float energy) {
                V d = normal * offset;
                V light = color * (power * energy);
                l.streak(a + d, b + d, width * scale, light, light);
            };
            band(0, 1, hue, 1.16f);
            band(.006f, .37f, white, 2.85f);
            band(-.023f, .7f, hue, .17f + .33f * spec);
            band(-.041f - .065f * (1 - hold), .40f, hue, .10f);
        }
        V point = blade.along(glint);
        l.glint(point, .141f * hold, hue, 2.7f * hold, blade.angle);
        l.streak(point, point, .055f, hue * (.31f * hold), {});
    }
    if (grind > 0) {
        const Edge blade = steelEdge(k, t, 0);
        const V p = blade.contact;
        // Keep the warm bloom at the moving contact point.
        float power = (.42f + .17f * cosf(59 * t) + 1.09f * flash) * grind * (crossed ? 1 : .78f);
        l.streak(p, p, .151f, amber * (power * .62f), {});
        l.streak(p, p, .063f, V{1, .58f, .21f} * (power * 2.77f), {});
        l.streak(p, p, .026f, white * (power * 6), {});
        l.glint(p, .40f, white, power * 3, blade.angle);
    }
}

// A few tangential streams of hot filings, each with a common launch angle and
// depth. Curl the motion blur along the ballistic arc and cool from tip to tail.
struct Filing {
    V origin, velocity;
    float birth, life, drag, fall, width, spin, phase;
    V pos(float t) const {
        return origin + velocity * ((1 - expf(-t * drag)) / drag) + V{0, .5f * fall * t * t, 0};
    }
    void draw(Light &l, float t) const {
        float age = t - birth;
        if (age < 0 || age > life)
            return;
        float u = age / life;
        V end = pos(age);
        float f = .56f + .44f * sq(cosf(phase + age * spin));
        float hot = f * (1 - ramp(.48f, 1.f, u)) * (1.2f - .39f * u);
        float w = width * (1 - .38f * u) / (1 - .26f * end.z);
        constexpr V copper{1, .094f, .004f};
        V tint = mix({1, .386f, .044f}, copper, ramp(.12f, .80f, u));
        V tip = mix({1, .79f, .38f}, tint, ramp(.028f, .376f, age));
        // Extend the exposure as drag slows the flight. Near the apex a narrow,
        // curved streak gives way to a dim copper point instead of a white bead.
        float shutter = .070f + .043f * ramp(.076f, .47f, age);
        float start = max(0.f, age - shutter);
        V tail = pos(start), mid = pos(.46f * start + .54f * age), near = pos(.16f * start + .84f * age);
        l.streak(tail, mid, w * .48f, {}, tint * (hot * 1.07f));
        l.streak(mid, near, w * .82f, tint * (hot * 1.07f), tint * (hot * 2.53f));
        l.streak(near, end, w, tint * (hot * 2.53f), tip * (hot * 3.2f));
        l.streak(mid, end, w * 3.27f, copper * (hot * .039f), tint * (hot * .18f));
    }
};

vector<Filing> grindSparks(Kind k) {
    const bool clash = k == Clash;
    mt19937 gen(clash ? 435029 : 70441);
    auto pick = [&](float lo, float hi) { return lo + (hi - lo) * float(gen() >> 8) / 16777216.f; };
    vector<Filing> filings;
    // The first impact throws the longest needles. A delayed, smaller spray
    // follows the slipping edge. The last fragments cool as they fall.
    for (int stream = 0; stream < (clash ? 8 : 5); ++stream) {
        int side = clash ? stream % 2 : 0;
        bool reverse = clash ? ((stream + 1) % 4 >= 2) : stream == 1;
        float release = stream / 2 * .069f + pick(-.008f, .008f);
        float angle = steelEdge(k, release, side).angle + (reverse ? pi : 0.f) + pick(-.315f, .231f);
        float depth = pick(-.75f, .68f);
        int group = stream < 2 ? 14 : 9;
        for (int i = 0; i < group; ++i) {
            float birth = release + pick(0, .057f);
            Edge edge = steelEdge(k, birth, side);
            bool falling = i < 2;
            float speed = falling ? pick(1.72f, 2.64f) : pick(1.94f, 5.13f);
            float spread = i % 3 == 0 ? .55f : .215f;
            float a = falling ? pick(-2.87f, -.35f) : angle + pick(-spread, spread);
            V v = polar(a, speed);
            v.z = depth + pick(-.46f, .46f);
            V p = edge.along(pick(-.096f, .08f));
            float life = falling ? 1.06f - birth : pick(.24f, .683f);
            float radius = falling ? pick(.0048f, .0072f) : pick(.0027f, .0065f);
            filings.push_back({p, v, birth, life, pick(3.54f, 5.13f), pick(1.61f, 2.63f), radius,
                               pick(15, 42), pick(0, 6.28f)});
        }
    }
    return filings;
}

// Cooler, isolated flecks accompany the wet impacts.
struct Spark {
    V at, velocity, hue;
    float birth, life, drag, gravity, radius, spin, phase;
    bool flake;
    V pos(float t) const {
        return at + velocity * ((1 - expf(-t * drag)) / drag) + V{0, .5f * gravity * t * t, 0};
    }
    void render(Light &light, float age) const {
        float dt = age - birth;
        if (dt < 0 || dt > life)
            return;
        float u = dt / life;
        V end = pos(dt);
        float flicker = .76f + .24f * cosf(dt * spin + phase);
        float energy = (1 - ramp(.21f, 1.f, u)) * (1.06f - .65f * u) * flicker;
        float depth = 1 / (1 - .28f * end.z);
        float w = radius * depth * (1 - .46f * u);
        V color = mix(hue, white, .16f * sq(1 - u));
        if (flake) {
            float angle = phase + spin * dt * .36f;
            V tip = polar(angle, w * 3.6f), face = polar(angle + pi * .5f, w * .48f);
            float lightness = powf(abs(cosf(angle * 2.35f)), 10);
            V tint = mix(hue, white, lightness);
            light.streak(end - tip, end + tip, w * .73f, hue * (energy * .18f), tint * (energy * 2));
            light.streak(end - tip * .73f + face, end + tip * .53f + face, w * .42f, tint * energy,
                         white * (lightness * energy * 5));
            if (lightness > .9f)
                light.glint(end, w * 3.1f, hue, lightness * energy, angle);
        } else {
            // Integrate the spark's shutter trail, including curvature as it falls.
            float shutter = .014f + .026f * sq(1 - u);
            float tail = max(0.f, dt - shutter);
            V m = pos(dt * .59f + tail * .41f);
            light.streak(pos(tail), m, w * .70f, {}, hue * (energy * .93f));
            light.streak(m, end, w, hue * (energy * .93f), color * (energy * 2.7f));
            if (radius > .0038f)
                light.streak(end, end, w * 1.47f, color * (energy * 3), {});
        }
    }
};

vector<Spark> fragments(Kind k) {
    mt19937 gen(73183 + int(k) * 839);
    auto pick = [&](float a = 0, float b = 1) { return a + (b - a) * float(gen() >> 8) / 16777216.f; };
    vector<Spark> sparks;
    int count = k == Deflect ? 16 : 6;
    for (int i = 0; i < count; ++i) {
        float u = pick(.29f, .71f);
        V base = path(k, u) * .61f;
        float angle = pick(-1.28f, .11f) + (pick() < .22f ? -2.13f : 0);
        float birth = pick(.0f, .052f) + .045f * (u - .29f);
        float speed = pick(.88f, 3.54f), drag = pick(3.35f, 6.1f);
        float radius = pick(.0025f, .0062f);
        V hue = mix(gold, steel, pick(.23f, .84f));
        float life = pick(.12f, .64f);
        // A few filings tumble well beyond the scrape. They drift, darken and drop.
        if (i < 5) {
            angle = pick(-2.51f, -.55f);
            speed = pick(.84f, 1.81f);
            drag = 3.73f;
            life = 1.09f;
            radius = .0063f;
        }
        V v = polar(angle, speed);
        v.z = pick(-1.12f, 1.11f);
        sparks.push_back({base, v, hue, birth, life, drag, pick(1.05f, 2.38f), radius, pick(26, 79),
                          pick(0, 6), i % 5 == 1});
    }
    return sparks;
}

// Pigment is accumulated as optical depth. A thick jet absorbs light while a
// thinning rim shows the color of the floor. Blood never emits light.
struct Pigment {
    vector<float> mass = vector<float>(n * n);
    void bead(V a, float radius, float opacity) {
        a = project(a);
        float x = (a.x + 1) * n * .5f, y = (a.y + 1) * n * .5f;
        float r = max(.8f, radius * n * .5f), inv = 1 / (r * r);
        for (int j = max(0, int(y - r)); j <= min(n - 1, int(y + r)); j++)
            for (int i = max(0, int(x - r)); i <= min(n - 1, int(x + r)); i++) {
                float d = sq(x - i - .5f) + sq(y - j - .5f);
                if (d < r * r)
                    mass[j * n + i] += opacity * sq(1 - d * inv);
            }
    }
    void filament(V a, V b, float radius, float density) {
        int steps = 1 + int(hypotf(b.x - a.x, b.y - a.y) / max(.002f, radius * .81f));
        for (int j = 0; j < steps; j++)
            bead(mix(a, b, float(j) / steps), radius, density);
    }
    float d(int x, int y) const { return mass[y * n + x]; }
    void composite(Bytes &plate, int side = pixels) const {
        const int stride = n / side;
        for (int y = 1; y < side - 1; y++)
            for (int x = 1; x < side - 1; x++) {
                float density = 0;
                for (int j = 0; j < stride; j++)
                    for (int i = 0; i < stride; i++)
                        density += d(x * stride + i, y * stride + j);
                float v = density / (stride * stride);
                if (v < .004f)
                    continue;
                int ix = x * stride, iy = y * stride;
                // Small wet highlights only on the light-facing surface of a droplet.
                float rim = ramp(.12f, 1.65f, v - d(ix - 1, iy - 1)) * (1 - ramp(1.55f, 4.2f, v));
                V blood = mix({.83f, .076f, .047f}, {.27f, .006f, .014f}, ramp(.44f, 6.0f, v));
                blood += V{.11f, .22f, .17f} * rim;
                float a = (1 - expf(-v)) *
                          ramp(side * .023f, side * .094f, min({x, y, side - 1 - x, side - 1 - y}));
                auto *p = &plate[4 * (y * side + x)];
                float under = (1 - a) * p[3] / 255.f;
                if (a + under < .004f)
                    continue;
                int ch = 0;
                for (float q : {blood.x, blood.y, blood.z}) {
                    p[ch] = lroundf(sat((q * a + under * p[ch] / 255.f) / (a + under)) * 255);
                    ++ch;
                }
                p[3] = lroundf((a + under) * 255);
            }
    }
};

struct Drop {
    V at, v;
    float birth, drag, radius, lifetime, gravity, ground;
    V pos(float t) const { return at + v * ((1 - expf(-drag * t)) / drag) + V{0, gravity * t * t * .5f, 0}; }
    void render(Pigment &ink, float t) const {
        float age = t - birth;
        if (age < 0 || age > lifetime)
            return;
        float phase = age / lifetime;
        V p = pos(age);
        float opacity = 1 - ramp(.48f, 1, phase);
        if (p.y > ground) {
            float a = 0, b = age;
            for (int i = 0; i < 10; ++i) {
                float m = (a + b) * .5f;
                if (pos(m).y < ground)
                    a = m;
                else
                    b = m;
            }
            V landing = pos(b);
            // Break into a compact round spot and a secondary bead aligned with the jet.
            float flatten = ramp(0.f, .038f, age - b);
            ink.bead(landing, radius * (1.11f + .46f * flatten), opacity * 1.52f);
            ink.bead(landing + V{v.x, v.z, 0} * (radius * flatten), radius * .68f, opacity * .72f);
            return;
        }
        float length = .014f + .045f * sq(1 - phase);
        float size = radius * (.81f + .25f * cosf(phase * 4));
        V tail = pos(max(0.f, age - length));
        ink.filament(tail, p, size * .76f, opacity * 1.14f);
        ink.bead(p, 1.52f * size, opacity * 3.23f);
    }
};

// A pressure pulse opens narrow streams along the cut. Speeds are correlated
// within a stream. Faster droplets stretch its tip and separate under drag.
vector<Drop> spray(Kind k) {
    vector<Drop> result;
    if (k != Deflect && k != Cut)
        return result;
    bool heavy = k == Cut;
    mt19937 gen(heavy ? 2479 : 9153);
    auto random = [&](float a = 0, float b = 1) { return a + (b - a) * float(gen() >> 8) / 16777216.f; };
    for (int strand = 0; strand < (heavy ? 17 : 7); ++strand) {
        float u = random(.23f, .69f);
        float start = .012f + .087f * u + random(0, .023f);
        float a = strand % 4 == 0 ? random(-3.54f, -2.62f) : random(-1.33f, .08f);
        float v0 = random(1.34f, 3.75f) * (heavy ? 1.f : .78f);
        float depth = random(-.89f, .78f);
        V origin = path(k, u) * (heavy ? .82f : .49f);
        int pieces = heavy ? 21 : 13;
        for (int j = 0; j < pieces; j++) {
            float f = float(j) / (pieces - 1);
            float spread = j % 3 == 0 ? .25f : .06f;
            V v = polar(a + random(-spread, spread) + .24f * f, v0 * (.26f + .86f * f));
            v.z = depth * f;
            float radius = random(.006f, .018f) * (1.08f - .38f * f) * (heavy ? 1.11f : .85f);
            float birth = start + .08f * (1 - f) + random(-.01f, .01f);
            float life = j % 11 == 0 ? 1.04f : random(.21f, .70f);
            result.push_back({origin, v, birth, random(2.42f, 4.41f), radius, life, random(2.85f, 5.02f),
                              random(.30f, .73f)});
        }
    }
    return result;
}

void wetEdge(Pigment &ink, Kind k, float t) {
    float travel = k == Cut ? .146f : .108f;
    float span = k == Cut ? .302f : .155f;
    if (t > travel + span)
        return;
    for (int j = 0; j < 302; ++j) {
        float u = (j + .5f) / 302;
        float age = t - travel * (1 - powf(1 - u, .62f));
        if (age < 0 || age > span)
            continue;
        float q = age / span;
        float taper = powf(sinf(pi * u), .69f);
        float pulse = (.84f + .11f * sinf(u * 73) + .08f * sinf(u * 143));
        V pt = path(k, u) + V{0, .023f + .087f * q * q, 0};
        float w = (k == Cut ? .043f : .014f) * taper * (1 - q) * pulse;
        ink.bead(pt, w, taper * sq(1 - q) * 1.13f);
        if (k == Cut) {
            pt.y += .043f * taper + .022f * sinf(u * 17) * q;
            ink.bead(pt, w * .28f, taper * sq(1 - q) * 1.8f);
        }
    }
}

// An arterial pulse casts a thin moving stream. Adjacent parcels share a launch
// direction until drag and changing pressure stretch the surface into separate beads.
// Simulate a full period, including the tail of the preceding pulse, once at bake time.
struct Parcel {
    V at, velocity;
    float release, drag, gravity, width, opacity, life;
    V pos(float age) const {
        return at + velocity * ((1.f - expf(-drag * age)) / drag) + V{0, gravity * age * age * .5f, 0};
    }
};

struct Spray {
    vector<vector<Parcel>> ribbons;
    vector<Parcel> mist;
    Spray() {
        mt19937 gen(729013);
        auto pick = [&](float lo, float hi) { return lo + (hi - lo) * float(gen() >> 8) / 16777216.f; };
        // Uneven impulses break up the silhouette. No sample depends on hero motion.
        constexpr float onset[] = {0, .143f, .34f, .604f, .752f};
        for (int p = 0; p < 5; ++p) {
            float s = (p % 2) ? -1.f : 1.f;
            const V origin = {s * .067f, pick(-.095f, .035f), pick(-.1f, .1f)};
            float phase = pick(0, 6.28f);
            for (int strand = 0; strand < 8; ++strand) {
                auto &jet = ribbons.emplace_back();
                bool leading = strand == 0;
                float direction = strand == 6 ? -s : s;
                float theta = leading ? pick(-.87f, -.21f) : pick(-1.34f, .52f);
                float start = onset[p] + pick(-.018f, .045f);
                float speed = leading ? 4.07f : pick(1.34f, 3.54f);
                float drag = pick(2.16f, 3.55f);
                float chord = pick(0, 6.28f);
                float depth = pick(-1.1f, 1.05f);
                float width = leading ? .020f : pick(.009f, .019f);
                int count = 88;
                for (int i = 0; i < count; ++i) {
                    const float u = float(i) / count;
                    float a = theta + .23f * sinf(9 * u + phase) + .076f * sinf(19 * u + chord) +
                              .025f * sinf(37 * u);
                    float v = speed * (1.16f - .68f * u + .096f * sinf(6 * u + chord));
                    V velocity = {direction * cosf(a) * v, v * sinf(a), depth + .58f * cosf(5 * u + phase)};
                    V at = origin + V{.044f * sinf(u * 6 + phase), .041f * sinf(u * 9 + chord),
                                      .09f * cosf(u * 5 + chord)};
                    float release = start + .166f * u;
                    float bead = width * pick(.68f, 1.47f);
                    jet.push_back(
                        {at, velocity, release, drag, 6.4f, bead, pick(.67f, 1.45f), pick(.29f, .49f)});
                    // A cloud of irregular satellite drops shears away along the same arc.
                    for (int j = 0; j < 2; ++j) {
                        V dv = {pick(-.79f, .79f), pick(-.85f, .85f), pick(-1.f, 1.f)};
                        float width = pick(.004f, .021f);
                        mist.push_back({at, velocity * pick(.53f, 1.16f) + dv, release + pick(-.024f, .035f),
                                        drag * pick(.94f, 2.4f), pick(3.2f, 9.1f), width, pick(.29f, 2.84f),
                                        pick(.14f, .38f)});
                    }
                }
            }
        }
    }

    void draw(Pigment &ink, float t) const {
        for (const auto &jet : ribbons) {
            V prev{};
            bool contiguous = false;
            for (const auto &drop : jet) {
                float dt = t - drop.release;
                float age = dt - floorf(dt);
                if (age >= drop.life) {
                    contiguous = false;
                    continue;
                }
                float u = age / drop.life;
                V q = drop.pos(age);
                float density = drop.opacity * (1 - ramp(.39f, 1, u)) * ramp(0, .018f, age);
                float radius = drop.width * (1.23f - .74f * u);
                if (contiguous && hypotf(q.x - prev.x, q.y - prev.y) < radius * 2.7f && u < .73f)
                    ink.filament(prev, q, radius * .61f, density);
                ink.bead(q, radius, density);
                prev = q;
                contiguous = true;
            }
        }
        for (const auto &drop : mist) {
            float dt = t - drop.release;
            float age = dt - floorf(dt);
            if (age >= drop.life)
                continue;
            float u = age / drop.life;
            float density = drop.opacity * ramp(0, .115f, u) * (1 - ramp(.52f, 1, u));
            V q = drop.pos(age);
            ink.bead(q, drop.width, density);
            // Soft, sparse overspray between the individual droplets.
            ink.bead(q, drop.width * 3.1f, density * .027f);
        }
    }
};

Bytes pressureSpray(float t) {
    static const Spray spray;
    Pigment ink;
    spray.draw(ink, t);
    constexpr int side = shots[Bleed].size;
    Bytes image(side * side * 4);
    ink.composite(image, side);
    return image;
}

Bytes render(const Material &mat, Kind k, int index, const vector<Filing> &filings,
             const vector<Spark> &sparks, const vector<Drop> &drops) {
    float t = (index + .42f) / shots[k].frames;
    if (k == Bleed)
        return pressureSpray(t);
    Light l;
    reflection(l, mat, k, t);
    if (!filings.empty()) {
        steelContact(l, k, t);
        for (const auto &f : filings)
            f.draw(l, t);
        return l.expose();
    }
    scrape(l, k, t);
    for (auto &s : sparks)
        s.render(l, t);
    Bytes plate = l.expose();
    if (!drops.empty()) {
        Pigment ink;
        wetEdge(ink, k, t);
        for (auto &d : drops)
            d.render(ink, t);
        ink.composite(plate);
    }
    return plate;
}

int main() {
    Material mat;
    fs::create_directories(directory);
    for (int kind = Guard; kind <= Bleed; kind++) {
        Kind k = Kind(kind);
        const auto &[id, frames, ms, size] = shots[k];
        const string name = id;
        const int width = frames / rows * size;
        const int height = rows * size;
        const auto filings = k == Guard || k == Clash ? grindSparks(k) : vector<Filing>{};
        const auto sparks = k == Cut || k == Deflect ? fragments(k) : vector<Spark>{};
        const auto drops = spray(k);
        ofstream mks(directory / (name + ".mks"));
        mks.exceptions(ios::badbit | ios::failbit);
        mks << "sequence 0\nclamp-extendlastframe\n";
        vector<Bytes> result(frames);
#pragma omp parallel for schedule(dynamic)
        for (int i = 0; i < frames; ++i)
            result[i] = render(mat, k, i, filings, sparks, drops);
        Bytes full(width * height * 4);
        for (int i = 0; i < frames; ++i) {
            string file = name + "_" + (i < 10 ? "0" : "") + to_string(i) + ".png";
            mks << "frame " << file << " " << fixed << setprecision(3) << ms / 1000.0 << "\n";
            save(directory / file, result[i], size, size);
            const int startX = i * size % width;
            const int startY = i * size / width * size;
            for (int y = 0; y < size; ++y)
                copy_n(&result[i][y * size * 4], size * 4, &full[((startY + y) * width + startX) * 4]);
        }
        save(gallery / (name + ".png"), full, width, height);
        cout << name << "  " << frames << " pictures in " << ms * frames << " ms\n";
    }
}
