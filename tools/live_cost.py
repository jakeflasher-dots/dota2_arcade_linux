"""Measure one foreground Dota 2 session. Never drives the game or changes settings.

Start the game with the Mesa overlay writing profiles/NAME.csv and the launch
epoch in NAME.start. Run live_cost.py --tag NAME [--label idle] [--seconds 10].
The probe samples only this foreground PID and device 0. GPU metrics are device
averages, not isolated Dota render timestamps or a CPU critical path.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import statistics
import subprocess
import sys
import threading
import time

PROFILES = Path(__file__).resolve().parents[3] / ".cache/lotus_ascent/profiles"
NSYS = PROFILES / "nsys/opt/nvidia/nsight-systems-cli/2026.6.1/target-linux-x64/nsys"
CONSOLE = Path.home() / ".local/share/Steam/steamapps/common/dota 2 beta/game/dota/console.log"
NS = 1_000_000_000
HZ = os.sysconf("SC_CLK_TCK")
READY = re.compile(r"^(\d\d/\d\d \d\d:\d\d:\d\d).*?\[Lotus\] Traveler ready at stop 0\b")


def foreground():
    info = json.loads(subprocess.check_output(["hyprctl", "-j", "activewindow"], timeout=3))
    if info.get("class") != "steam_app_570" or int(info.get("pid", 0)) <= 0:
        raise ValueError("Dota 2 must be the foreground steam_app_570 window")
    return int(info["pid"])


def snapshot(proc, csv):
    # Parse fields after the final ')' because comm may itself contain spaces.
    fields = (proc / "stat").read_text().rsplit(") ", 1)[1].split()
    sched = (proc / "schedstat").read_text().split()
    offset = os.fstat(csv.fileno()).st_size
    return dict(utc=time.time_ns(), mono=time.monotonic_ns(), offset=offset,
                ticks=int(fields[11])+int(fields[12]), start=int(fields[19]),
                runtime=int(sched[0]), wait=int(sched[1]))


def resident(proc):
    values = {}
    for line in (proc / "status").read_text().splitlines():
        key, _, value = line.partition(":")
        if key in ("VmRSS", "VmHWM"):
            values[key] = int(value.split()[0])/1024
    return values["VmRSS"], values["VmHWM"]


def process_vram(pid):
    # --query-compute-apps can omit graphics clients. Select this single G/C
    # context owner from the device's PID report and retain no other records.
    raw = subprocess.check_output(["nvidia-smi", "-i", "0", "-q", "-d", "PIDS"],
                                  timeout=3, stderr=subprocess.DEVNULL, text=True)
    target = False
    for line in raw.splitlines():
        key, _, value = line.partition(":")
        key, value = key.strip().casefold(), value.strip()
        if key in ("process id", "pid"):
            target = value == str(pid)
        if target and key in ("used gpu memory", "used memory", "gpu memory usage") and value.endswith(" MiB"):
            return float(value.split()[0])
    raise ValueError("No graphics VRAM figure for the foreground PID on device 0")


def memory_samples(proc, pid, stop, samples, errors):
    while not stop.is_set():
        before = time.monotonic_ns()
        try:
            rss, hwm = resident(proc)
            try:
                vram = process_vram(pid)
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                errors.add(str(exc))
                vram = None
            after = time.monotonic_ns()
            samples.append((before,after,rss,hwm,vram))
        except OSError as exc:
            errors.add(str(exc))
            return
        stop.wait(max(0, 1-(time.monotonic_ns()-before)/NS))


def memory_report(samples, begin, end, final_ram):
    points = [dict(t_s=round((a-begin)/NS,3), rss_mib=rss, hwm_mib=hwm, vram_mib=vram)
              for a,b,rss,hwm,vram in samples if a >= begin and b <= end]
    rss = [p["rss_mib"] for p in points]+[final_ram[0]]
    vram = [p["vram_mib"] for p in points if p["vram_mib"] is not None]
    return dict(rss_median_mib=statistics.median(rss), rss_max_mib=max(rss),
                rss_final_mib=final_ram[0], vmhwm_mib=final_ram[1],
                vram_median_mib=statistics.median(vram) if vram else None,
                vram_max_mib=max(vram, default=None), samples=points)


def loading_estimate(tag, until):
    marker = PROFILES / f"{tag}.start"
    if not marker.is_file() or not CONSOLE.is_file():
        return None
    launch = float(marker.read_text().strip())
    year = dt.datetime.fromtimestamp(launch).year
    with CONSOLE.open(errors="replace") as stream:
        for line in stream:
            match = READY.search(line)
            if not match:
                continue
            for y in (year,year+1):
                try:
                    ready = dt.datetime.strptime(f"{y}/{match[1]}", "%Y/%m/%d %H:%M:%S").timestamp()
                except ValueError:
                    continue
                if math.floor(launch) <= ready <= until:
                    return dict(launch_epoch_s=launch, ready_local=match[1],
                                estimated_seconds=round(max(0,ready-launch),3), resolution_s=1)
    return None


def frame_summary(csv, begin, end):
    if end <= begin:
        raise ValueError("The live Mesa present log did not grow in the sample window")
    # Read only appended, newline-terminated rows. The first interval might
    # straddle the left boundary. Retain its present for rates, omit its timing.
    csv.seek(begin-1)
    aligned = csv.read(1) == b"\n"
    block = csv.read(end-begin)
    lines = block.split(b"\n")[:-1]
    if not aligned:
        lines = lines[1:]
    if len(lines) < 2:
        raise ValueError("Need at least two fresh presents in the Mesa log")
    durations = sorted(int(line.split(b",")[3]) for line in lines[1:])
    n = len(durations)
    return dict(presents=len(lines), intervals=n, interval_sum_ms=sum(durations)/1000,
                median_ms=statistics.median(durations)/1000,
                p95_ms=durations[math.ceil(.95*n)-1]/1000,
                p99_ms=durations[math.ceil(.99*n)-1]/1000, max_ms=durations[-1]/1000,
                gt25ms=sum(t > 25000 for t in durations),
                gt33_3ms=sum(t > 33300 for t in durations))


def gpu_report(path, begin_ns, end_ns, ms_per_present):
    with sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True) as db:
        epoch = db.execute("SELECT utcEpochNs FROM TARGET_INFO_SESSION_START_TIME LIMIT 1").fetchone()
        if not epoch:
            raise ValueError("No Nsight Systems session clock")
        lo, hi = begin_ns-epoch[0], end_ns-epoch[0]
        rows = db.execute("""
            SELECT g.metricId, m.metricName, COUNT(g.value), AVG(g.value),
                   MIN(g.timestamp), MAX(g.timestamp)
            FROM GPU_METRICS g JOIN TARGET_INFO_GPU_METRICS m
              ON g.metricId=m.metricId AND g.typeId=m.typeId
            WHERE g.metricId IN (0,6) AND g.timestamp >= ? AND g.timestamp < ?
              AND g.value IS NOT NULL
            GROUP BY g.typeId, g.metricId, m.metricName
        """, (lo, hi)).fetchall()
    counters = {}
    for metric, name, n, mean, start, end in rows:
        expected = "gr active" if metric == 6 else "gpc"
        if metric in counters or expected not in name.lower():
            raise ValueError(f"Unexpected device metric {metric} ({name})")
        counters[metric] = dict(name=name, samples=n, mean=mean,
                                first_offset_ms=(start-lo)/1e6, last_gap_ms=(hi-end)/1e6)
    if 6 not in counters or 0 not in counters:
        raise ValueError("Both GR Active and GPC clock are required inside the sample window")
    gr = counters[6]
    coverage = 1-(gr["first_offset_ms"]+gr["last_gap_ms"])*1e6/(hi-lo)
    busy = gr["mean"]*ms_per_present/100 if coverage >= .98 else None
    return dict(source=path.name, session_epoch_ns=epoch[0], device=0, nominal_hz=2000,
                gr_active_pct=gr["mean"], gpc_clock=counters[0]["mean"], counters=counters,
                gr_span_ratio=coverage, device_graphics_busy_ms_per_present=busy)


def measure(args):
    pid = foreground()
    proc = Path("/proc")/str(pid)
    stem = f"{args.tag}-{args.label}"
    gpu_base = PROFILES / f"{stem}-gpu"
    csv_path = PROFILES / f"{args.tag}.csv"
    warnings = set()
    samples = []
    stop = threading.Event()
    sampler = threading.Thread(target=memory_samples, args=(proc,pid,stop,samples,warnings), daemon=True)
    with csv_path.open("rb") as csv:
        header = [s.strip() for s in csv.readline().split(b",")]
        if header[:5] != [b"device",b"format",b"fps",b"frame_timing(us)",b"submit"]:
            raise ValueError(f"Expected a Mesa frame_timing(us) log at {csv_path}")
        # Profile on both sides of the actual sample to exclude startup/export.
        command = [str(args.nsys), "profile", "-s", "none", "--cpuctxsw=none", "--trace=none",
                   "--gpu-metrics-devices=0", "--gpu-metrics-frequency=2000",
                   f"--duration={math.ceil(args.seconds)+4}", "--export=sqlite",
                   "--force-overwrite=true", "-o", str(gpu_base)]
        profiler = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        try:
            time.sleep(2)
            if foreground() != pid:
                raise ValueError("Foreground Dota PID changed during profiler startup")
            start = snapshot(proc,csv)
            sampler.start()
            deadline = start["mono"]+round(NS*args.seconds)
            time.sleep(max(0,(deadline-time.monotonic_ns())/NS))
            end = snapshot(proc,csv)
            stop.set()
            final_ram = resident(proc)
            if foreground() != pid or start["start"] != end["start"]:
                raise ValueError("Dota 2 left the foreground or restarted during measurement")
            if not os.path.samestat(csv_path.stat(), os.fstat(csv.fileno())):
                raise ValueError("The active Mesa present log changed during measurement")
            frames = frame_summary(csv,start["offset"],end["offset"])
        finally:
            stop.set()
            if sampler.is_alive():
                sampler.join()
            _, err = profiler.communicate()
    seconds = (end["mono"]-start["mono"])/NS
    n = frames["presents"]
    if abs(frames["interval_sum_ms"]/1000-seconds) > max(.10,.03*seconds):
        warnings.add("Logged intervals diverge from elapsed time. Check CSV buffering and edge frames.")
    cpu = dict(tick_hz=HZ, process_ticks=end["ticks"]-start["ticks"],
               process_ms_per_present=(end["ticks"]-start["ticks"])*1000/HZ/n,
               main_ms_per_present=(end["runtime"]-start["runtime"])/1e6/n,
               main_queue_ms_per_present=(end["wait"]-start["wait"])/1e6/n)
    gpu = None
    if profiler.returncode:
        warnings.add(f"Nsight Systems exit {profiler.returncode}. {err.strip()[-320:]}")
    elif abs((end["utc"]-start["utc"])/NS-seconds) > .005:
        warnings.add("System time changed during sampling. GPU alignment unavailable.")
    else:
        try:
            gpu = gpu_report(Path(str(gpu_base)+".sqlite"),start["utc"],end["utc"],1000*seconds/n)
            if gpu["device_graphics_busy_ms_per_present"] is None:
                warnings.add("GR Active samples cover under 98% of the window")
        except (sqlite3.Error, ValueError, OSError) as exc:
            warnings.add(str(exc))
    memory = memory_report(samples,start["mono"],end["mono"],final_ram)
    loading = loading_estimate(args.tag,start["utc"]/NS)
    data = dict(tag=args.tag, label=args.label, foreground_pid=pid, duration_s=seconds,
                begin_epoch_ns=start["utc"], end_epoch_ns=end["utc"],
                csv_start_offset=start["offset"], csv_end_offset=end["offset"],
                fps=n/seconds, frames=frames, cpu=cpu, gpu=gpu, memory=memory,
                loading=loading, warnings=sorted(warnings))
    output = PROFILES / f"{stem}.json"
    output.write_text(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+"\n")
    vram = memory["vram_median_mib"]
    busy = gpu and gpu["device_graphics_busy_ms_per_present"]
    print(f"{stem} · {seconds:.3f}s · {n} presents · {n/seconds:.2f} FPS")
    print("Intervals (ms) median {median_ms:.3f}  p95 {p95_ms:.3f}  p99 {p99_ms:.3f}"
          "  max {max_ms:.3f}  >25 {gt25ms}  >33.3 {gt33_3ms}".format(**frames))
    print("CPU ms/present process {process_ms_per_present:.3f}  main {main_ms_per_present:.3f}"
          "  queue {main_queue_ms_per_present:.3f}".format(**cpu))
    if gpu:
        # Retain the raw GPC trace with its Nsight metadata. Some driver /
        # export pairs report a value in Hz under a MHz column heading.
        print(f"Device GR Active {gpu['gr_active_pct']:.2f}%  graphics busy " +
              (f"{busy:.3f} ms/present" if busy is not None else "unavailable"))
    print(f"MiB  RSS {memory['rss_median_mib']:.1f}  HWM {memory['vmhwm_mib']:.1f}  VRAM "
          + (f"{vram:.1f}" if vram is not None else "unavailable") +
          (f"  ready ~{loading['estimated_seconds']:.1f}s (1s clock)" if loading else "  ready unknown"))
    print(output)
    for warning in sorted(warnings):
        print(f"Warning — {warning}",file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag",required=True)
    parser.add_argument("--label",default="idle")
    parser.add_argument("--seconds",type=float,default=10)
    parser.add_argument("--nsys",type=Path,default=NSYS)
    args = parser.parse_args()
    if not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", s) for s in (args.tag,args.label)):
        parser.error("Use a simple filename stem for tag and label")
    if not math.isfinite(args.seconds) or args.seconds <= 0:
        parser.error("Duration must be a positive number of seconds")
    try:
        measure(args)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1,f"Live measurement failed — {exc}\n")


if __name__ == "__main__":
    main()
