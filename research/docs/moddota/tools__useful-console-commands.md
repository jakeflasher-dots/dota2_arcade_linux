<!-- Harvested for dota2-arcade-linux research.
     Source: https://moddota.com/tools/useful-console-commands
     Repo file: research/repos/moddota.github.io/_articles/tools/useful-console-commands.md (commit 3a80903 2026-03-28)
     License: ModDota community articles (see moddota.github.io repo; attribution to listed author). Content unmodified except MDX import/JSX stripping. -->

---
title: Useful Console Commands
author: Noya
steamId: '76561198046984233'
date: 22.02.2015
---

# Useful Console Commands

Here are the console commands useful for modding.

`dota_launch_custom_game <addon_name> <map_name>`: Launches the map_name inside the addon_name content folder. This avoids having to open the map in hammer. You can `disconnect` or `restart` at any point.

`entityreport`: prints all the spawned entities as a list of index and class

![img](/images/external/g7Tp0-950028a084.png)

`entitysummary`: prints a summary with the percentage of each entity class

![img](/images/external/g7TmQ-9dd2962c89.png)

`soundlist`: all the sounds playing at the current time, and total memory used

![img](/images/external/g7TlG-cd98c96995.png)

`script_help2`: shows the list of all the Game API functions

![img](/images/external/g7U5Z-a72fc9be17.jpg)

`dota_modifier_dump`: shows a list of all the modifiers currently applied to every entity

![img](/images/external/g7U53-ad13d17fae.jpg)

`host_timescale <float>`: Speeds the game up to that number

*(video omitted)*

_host_timescale 10_
