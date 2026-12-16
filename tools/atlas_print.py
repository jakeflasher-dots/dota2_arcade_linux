"""The printable route plate. All geometry and labels come from the review graph."""
from html import escape
from math import hypot, sin, cos

PAPER = "#10252f"
INK = "#e7f1ee"
MUTED = "#9bb6bf"
GOLD = "#f4ce8d"
JADE = "#63debe"
AMBER = "#ffb575"
CHAPTERS = {"ferry": "Lotus Ferry", "pine": "Pine Ridge", "maple": "Maple Pool", "frost": "Frostcrown"}


def plate(graph, traversals):
    rows, edges = graph.rows, graph.edges
    n = len(rows)
    width = max(1096, 432+max(map(len,rows))*84)
    height = 306+(n-1)*52
    field = width-432
    middle = 212+field/2
    result = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="name desc">',
              f'<title id="name">Lotus Ascent · {escape(graph.key)}</title>',
              '<desc id="desc">Read upwards. Stops on a tier run west to east. The right columns count stops, forks and outbound edges.</desc>',
              '<style>text{font-family:"DejaVu Sans",sans-serif} .mono{font-family:"DejaVu Sans Mono",monospace}</style>',
              f'<rect width="100%" height="100%" fill="{PAPER}"/>']
    put = result.append

    def text(x, y, value, size=14, color=INK, align="start", bold=400, font=""):
        put(f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="{align}" font-size="{size}" fill="{color}" font-weight="{bold}" class="{font}">{escape(str(value))}</text>')

    def line(x, y, u, v, color, weight=1):
        put(f'<path d="M{x:.1f},{y:.1f} L{u:.1f},{v:.1f}" stroke="{color}" stroke-width="{weight}"/>')

    def ring(x,y,r,fill,border,stroke=1.5):
        put(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{fill}" stroke="{border}" stroke-width="{stroke}"/>')

    def ypos(i):
        return 182+(n-1-i)*52

    # Seven petals form the expedition seal.
    for i in range(7):
        a = i*360/7
        put(f'<path transform="translate(52 54) rotate({a:.2f})" d="M0 -22 Q9 -10 0 -4 Q-9 -10 0 -22 Z" fill="{GOLD}"/>')
    ring(52,54,2,GOLD,GOLD)
    title = {"switchback24":"Switchback 24", "legacy20":"Legacy 20", "ridge24":"Ridge 24"}.get(graph.key,"Route plan")
    text(90,45,"Lotus Ascent · "+title,24,INK,bold=700)
    text(92,74,"Follow one edge up to the next tier at each step.",14,MUTED)
    counts = [
        ("Ordinary tiers",n-3),
        ("Ordinary stops",sum(map(len,rows[1:-2]))),
        ("Total edges",sum(map(len,edges.values()))),
        ("Ordinary forks",sum(len(edges[v])>1 for row in rows[1:-2] for v in row)),
    ]
    for j,(k,val) in enumerate(counts):
        x = width-554+j*136
        text(x,39,k,14,MUTED)
        text(x,74,val,min(24,266//len(str(val))),GOLD,bold=600,font="mono")
    line(28,101,width-28,101,"#52646a")
    text(32,132,"District",14,MUTED)
    text(176,132,"Tier",14,MUTED,"middle")
    text(middle,132,"West           ↑ Climb north           East",14,MUTED,"middle")
    for j,t in enumerate(("Stops","Forks","Exits")):
        text(width-173+60*j,132,t,14,MUTED,"middle")
    centers = {}
    groups = list(dict.fromkeys(graph.regions[1:-2]))
    for idx, key in enumerate(groups):
        block = [i for i in range(n) if graph.regions[i]==key]
        north, south = ypos(max(block))-26, ypos(min(block))+26
        cy = (south+north)/2
        if idx%2:
            put(f'<rect x="0" y="{north}" width="{width}" height="{south-north}" fill="#152e3b"/>')
        line(28,north,width-28,north,"#29424d")
        line(25,north+2,25,south-2,["#3e897f","#609bb2","#b07d5a","#8fafd4"][idx%4],3)
        text(42,cy-14,f"{idx+1:02}",14,GOLD,bold=600,font="mono")
        text(42,cy+14,CHAPTERS.get(key,key),15,INK,bold=600)
    line(28,ypos(1)+26,width-28,ypos(1)+26,"#29424d")
    for i,row in enumerate(rows):
        y = ypos(i)
        z = len(row)
        stride = min(122, field/max(1,z))
        bend = (30*sin(i*.65)+10*cos(i*.95)) if i and i < n-2 else 0
        for j,k in enumerate(row):
            centers[k]=(middle+bend+(j-(z-1)*.5)*stride, y)
        if i and i<n-2:
            text(176,y+5,f"{i:02}",15,INK,"middle",font="mono")
        else:
            text(42,y+5,("Trailhead" if not i else "Black Dragon" if i==n-2 else "Throne"),16,GOLD,bold=600)
        for j,value in enumerate((z,sum(len(edges[k])>1 for k in row),sum(len(edges[k]) for k in row))):
            text(width-173+60*j,y+5,value,15,INK if j==0 else MUTED,"middle",font="mono")

    tint, highlighted = {}, {}
    tips = set()
    for path in traversals:
        color = JADE if centers[path[0]][0] < centers[path[-1]][0] else AMBER
        tips.update((path[0],path[-1]))
        tint.update({v:color for v in path})
        highlighted.update({(a,b):color for a,b in zip(path,path[1:])})
    for v,targets in edges.items():
        x,y=centers[v]
        for k in targets:
            u,t=centers[k]
            color=highlighted.get((v,k),"#658795")
            line(x,y,u,t,color,3.8 if (v,k) in highlighted else 1.8)
            # Tiny chevrons, kept clear of disk labels at either end.
            cx,cy = (x+u)/2,(y+t)/2
            dist=hypot(u-x,t-y)
            dx,dy=(u-x)/dist,(t-y)/dist
            for sign in (-1,1):
                line(cx+3*dx,cy+3*dy,cx-3*dx+sign*4*dy,cy-3*dy-sign*4*dx,color,1.8)
    for k,(x,y) in centers.items():
        terminal=k in ("S","B","T")
        if terminal:
            ring(x,y,18,PAPER,GOLD,2)
            text(x,y+5,k,16,GOLD,"middle",700,"mono")
            continue
        fork=len(edges[k])>1
        color=tint.get(k, "#c2dae3" if fork else "#82a4b3")
        ring(x,y,14,color if fork else PAPER,color,2 if k in tint else 1.5)
        if k in tips:
            ring(x,y,19,"none",GOLD,1.6)
        label = k.lstrip("0123456789") or k
        text(x,y+5,label,14,PAPER if fork else color if k in tint else INK,"middle",700,"mono")
    line(28,height-84,width-28,height-84,"#52646a")
    ring(46,height-45,8,INK,INK)
    text(63,height-40,"Fork",14)
    ring(142,height-45,8,PAPER,MUTED)
    text(160,height-40,"One exit",14)
    ring(256,height-45,10,PAPER,GOLD)
    text(274,height-40,"Crossing endpoints",14)
    if highlighted:
        line(width-594,height-45,width-563,height-45,JADE,4)
        text(width-549,height-40,"Eastbound",14)
        line(width-435,height-45,width-404,height-45,AMBER,4)
        text(width-390,height-40,"Westbound",14)
        text(width-30,height-40,"All crossings use existing edges",14,GOLD,"end",600)
    put("</svg>")
    return "\n".join(result)+"\n"
