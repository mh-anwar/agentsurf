
## repair against empty

**all tasks** (25 tasks, 75 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.96 | 0.96 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.40 | 3.29 | -0.11 (-0.40 to 0.15) | 0.533 | no difference shown |
| failed steps | 0.47 | 0.51 | +0.04 (-0.04 to 0.13) | 0.563 | no difference shown |
| input tokens | 27,785 | 26,792 | -993.11 (-3,474 to 1,027) | 0.437 | no difference shown |
| output tokens | 661.56 | 660.03 | -1.53 (-47.75 to 39.56) | 0.946 | no difference shown |
| total seconds | 8.72 | 8.67 | -0.05 (-0.55 to 0.46) | 0.858 | no difference shown |
| tool seconds | 3.64 | 3.72 | +0.08 (-0.35 to 0.46) | 0.716 | no difference shown |

**local** (12 tasks, 36 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 1.00 | 1.00 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 4.03 | 3.64 | -0.39 (-0.89 to 0.06) | 0.188 | no difference shown |
| failed steps | 0.28 | 0.25 | -0.03 (-0.08 to 0.00) | 1.000 | no difference shown |
| input tokens | 32,485 | 28,974 | -3,511 (-7,795 to 135.56) | 0.118 | no difference shown |
| output tokens | 748.28 | 721.61 | -26.67 (-106.64 to 43.14) | 0.549 | no difference shown |
| total seconds | 8.12 | 8.09 | -0.03 (-0.69 to 0.70) | 0.936 | no difference shown |
| tool seconds | 2.46 | 2.80 | +0.33 (-0.24 to 0.83) | 0.269 | no difference shown |

**live** (13 tasks, 39 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.92 | 0.92 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.82 | 2.97 | +0.15 (-0.05 to 0.33) | 0.246 | no difference shown |
| failed steps | 0.64 | 0.74 | +0.10 (-0.03 to 0.26) | 0.375 | no difference shown |
| input tokens | 23,447 | 24,778 | +1,331 (-158.23 to 2,691) | 0.107 | no difference shown |
| output tokens | 581.51 | 603.18 | +21.67 (-20.90 to 63.15) | 0.361 | no difference shown |
| total seconds | 9.28 | 9.22 | -0.06 (-0.82 to 0.64) | 0.877 | no difference shown |
| tool seconds | 4.72 | 4.56 | -0.15 (-0.75 to 0.38) | 0.637 | no difference shown |

**held-out tasks** (7 tasks, 21 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.86 | 0.86 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.81 | 3.05 | +0.24 (0.05 to 0.48) | 0.250 | no difference shown |
| failed steps | 0.43 | 0.67 | +0.24 (0.05 to 0.48) | 0.250 | no difference shown |
| input tokens | 23,662 | 25,780 | +2,118 (746.10 to 3,563) | 0.031 | worse |
| output tokens | 712.19 | 734.67 | +22.48 (-21.52 to 72.00) | 0.453 | no difference shown |
| total seconds | 9.13 | 8.95 | -0.18 (-1.27 to 0.77) | 0.766 | no difference shown |
| tool seconds | 4.24 | 3.91 | -0.33 (-1.24 to 0.41) | 0.609 | no difference shown |

**pages where a first try tends to miss** (6 tasks, 18 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.83 | 0.83 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.83 | 3.00 | +0.17 (0.06 to 0.28) | 0.250 | no difference shown |
| failed steps | 0.89 | 1.00 | +0.11 (-0.11 to 0.39) | 0.750 | no difference shown |
| input tokens | 24,800 | 26,481 | +1,681 (490.78 to 2,980) | 0.063 | no difference shown |
| output tokens | 660.67 | 670.17 | +9.50 (-26.94 to 57.56) | 0.781 | no difference shown |
| total seconds | 10.20 | 9.93 | -0.27 (-1.60 to 1.02) | 0.781 | no difference shown |
| tool seconds | 5.29 | 5.02 | -0.27 (-1.44 to 0.82) | 0.750 | no difference shown |

**something lies ahead** (17 tasks, 51 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.94 | 0.94 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.65 | 3.49 | -0.16 (-0.51 to 0.12) | 0.500 | no difference shown |
| failed steps | 0.51 | 0.49 | -0.02 (-0.08 to 0.04) | 1.000 | no difference shown |
| input tokens | 29,409 | 28,043 | -1,366 (-4,579 to 1,032) | 0.452 | no difference shown |
| output tokens | 716.41 | 713.88 | -2.53 (-64.82 to 52.18) | 0.943 | no difference shown |
| total seconds | 9.26 | 9.27 | +0.01 (-0.63 to 0.64) | 0.978 | no difference shown |
| tool seconds | 3.90 | 4.02 | +0.12 (-0.44 to 0.62) | 0.684 | no difference shown |

**nothing lies ahead** (8 tasks, 24 pairs)

| | empty | repair | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 1.00 | 1.00 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.88 | 2.87 | -0.00 (-0.50 to 0.46) | 0.891 | no difference shown |
| failed steps | 0.38 | 0.54 | +0.17 (0.00 to 0.42) | 0.500 | no difference shown |
| input tokens | 24,336 | 24,136 | -199.96 (-4,081 to 3,184) | 0.930 | no difference shown |
| output tokens | 545.00 | 545.58 | +0.58 (-54.58 to 54.21) | 0.992 | no difference shown |
| total seconds | 7.57 | 7.41 | -0.16 (-1.03 to 0.62) | 0.734 | no difference shown |
| tool seconds | 3.07 | 3.07 | -0.00 (-0.59 to 0.53) | 1.000 | no difference shown |

empty: 75 runs, 72 passed, a memory shown in 0

repair: 75 runs, 72 passed, a memory shown in 12

ahead: 75 runs, 72 passed, a memory shown in 30

stale: 48 runs, 45 passed, a memory shown in 39

load when a run started: 7 to 10, median 8

## ahead against empty

**all tasks** (25 tasks, 75 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.96 | 0.96 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.40 | 3.40 | -0.00 (-0.31 to 0.31) | 0.944 | no difference shown |
| failed steps | 0.47 | 0.41 | -0.05 (-0.16 to 0.05) | 0.465 | no difference shown |
| input tokens | 27,785 | 28,261 | +475.87 (-1,800 to 2,794) | 0.693 | no difference shown |
| output tokens | 661.56 | 665.44 | +3.88 (-44.75 to 55.04) | 0.889 | no difference shown |
| total seconds | 8.72 | 8.69 | -0.03 (-0.94 to 1.07) | 0.968 | no difference shown |
| tool seconds | 3.64 | 3.63 | -0.00 (-0.76 to 0.93) | 0.995 | no difference shown |

**local** (12 tasks, 36 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 1.00 | 1.00 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 4.03 | 3.89 | -0.14 (-0.53 to 0.25) | 0.625 | no difference shown |
| failed steps | 0.28 | 0.19 | -0.08 (-0.22 to 0.00) | 0.500 | no difference shown |
| input tokens | 32,485 | 31,912 | -573.08 (-3,361 to 2,226) | 0.701 | no difference shown |
| output tokens | 748.28 | 739.94 | -8.33 (-83.89 to 72.39) | 0.846 | no difference shown |
| total seconds | 8.12 | 7.90 | -0.22 (-1.34 to 0.73) | 0.723 | no difference shown |
| tool seconds | 2.46 | 2.32 | -0.15 (-1.05 to 0.46) | 0.922 | no difference shown |

**live** (13 tasks, 39 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.92 | 0.92 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.82 | 2.95 | +0.13 (-0.33 to 0.59) | 0.676 | no difference shown |
| failed steps | 0.64 | 0.62 | -0.03 (-0.18 to 0.15) | 1.000 | no difference shown |
| input tokens | 23,447 | 24,891 | +1,444 (-1,988 to 5,057) | 0.450 | no difference shown |
| output tokens | 581.51 | 596.67 | +15.15 (-40.41 to 84.67) | 0.715 | no difference shown |
| total seconds | 9.28 | 9.43 | +0.15 (-1.23 to 2.11) | 0.937 | no difference shown |
| tool seconds | 4.72 | 4.85 | +0.13 (-1.00 to 1.83) | 0.983 | no difference shown |

**held-out tasks** (7 tasks, 21 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.86 | 0.86 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.81 | 3.24 | +0.43 (0.05 to 0.86) | 0.188 | no difference shown |
| failed steps | 0.43 | 0.48 | +0.05 (-0.19 to 0.33) | 1.000 | no difference shown |
| input tokens | 23,662 | 27,844 | +4,182 (686.05 to 8,129) | 0.109 | no difference shown |
| output tokens | 712.19 | 791.86 | +79.67 (-32.05 to 211.10) | 0.344 | no difference shown |
| total seconds | 9.13 | 9.08 | -0.04 (-1.28 to 1.11) | 0.969 | no difference shown |
| tool seconds | 4.24 | 3.76 | -0.48 (-1.23 to 0.19) | 0.281 | no difference shown |

**pages where a first try tends to miss** (6 tasks, 18 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.83 | 0.83 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.83 | 3.39 | +0.56 (0.06 to 1.06) | 0.250 | no difference shown |
| failed steps | 0.89 | 0.83 | -0.06 (-0.33 to 0.28) | 1.000 | no difference shown |
| input tokens | 24,800 | 29,769 | +4,970 (272.17 to 9,926) | 0.188 | no difference shown |
| output tokens | 660.67 | 714.50 | +53.83 (-49.28 to 178.50) | 0.531 | no difference shown |
| total seconds | 10.20 | 11.04 | +0.84 (-1.95 to 4.82) | 0.844 | no difference shown |
| tool seconds | 5.29 | 5.84 | +0.54 (-1.81 to 4.17) | 0.969 | no difference shown |

**something lies ahead** (17 tasks, 51 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.94 | 0.94 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.65 | 3.73 | +0.08 (-0.31 to 0.45) | 0.774 | no difference shown |
| failed steps | 0.51 | 0.51 | +0.00 (-0.14 to 0.14) | 1.000 | no difference shown |
| input tokens | 29,409 | 30,754 | +1,345 (-1,592 to 4,289) | 0.407 | no difference shown |
| output tokens | 716.41 | 732.90 | +16.49 (-50.08 to 86.86) | 0.661 | no difference shown |
| total seconds | 9.26 | 9.64 | +0.38 (-0.85 to 1.89) | 0.683 | no difference shown |
| tool seconds | 3.90 | 4.18 | +0.28 (-0.76 to 1.63) | 0.750 | no difference shown |

**nothing lies ahead** (8 tasks, 24 pairs)

| | empty | ahead | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 1.00 | 1.00 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.88 | 2.71 | -0.17 (-0.63 to 0.33) | 0.563 | no difference shown |
| failed steps | 0.38 | 0.21 | -0.17 (-0.29 to -0.04) | 0.125 | no difference shown |
| input tokens | 24,336 | 22,965 | -1,371 (-4,250 to 1,797) | 0.422 | no difference shown |
| output tokens | 545.00 | 522.08 | -22.92 (-68.67 to 37.38) | 0.461 | no difference shown |
| total seconds | 7.57 | 6.68 | -0.89 (-1.90 to 0.16) | 0.164 | no difference shown |
| tool seconds | 3.07 | 2.47 | -0.60 (-1.40 to 0.14) | 0.211 | no difference shown |

empty: 75 runs, 72 passed, a memory shown in 0

repair: 75 runs, 72 passed, a memory shown in 12

ahead: 75 runs, 72 passed, a memory shown in 30

stale: 48 runs, 45 passed, a memory shown in 39

load when a run started: 7 to 10, median 8

## stale against empty

**all tasks** (16 tasks, 48 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.94 | 0.94 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.75 | 3.83 | +0.08 (-0.40 to 0.52) | 0.801 | no difference shown |
| failed steps | 0.50 | 0.56 | +0.06 (-0.17 to 0.31) | 0.758 | no difference shown |
| input tokens | 30,955 | 32,441 | +1,486 (-2,525 to 5,380) | 0.474 | no difference shown |
| output tokens | 765.10 | 785.25 | +20.15 (-70.10 to 106.15) | 0.665 | no difference shown |
| total seconds | 9.71 | 9.40 | -0.30 (-1.73 to 1.04) | 0.686 | no difference shown |
| tool seconds | 4.09 | 3.68 | -0.41 (-1.56 to 0.55) | 0.515 | no difference shown |

**local** (9 tasks, 27 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 1.00 | 1.00 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 4.52 | 4.33 | -0.19 (-0.89 to 0.44) | 0.750 | no difference shown |
| failed steps | 0.37 | 0.30 | -0.07 (-0.30 to 0.15) | 1.000 | no difference shown |
| input tokens | 36,192 | 35,951 | -241.00 (-6,159 to 5,559) | 1.000 | no difference shown |
| output tokens | 860.04 | 887.78 | +27.74 (-100.48 to 151.00) | 0.750 | no difference shown |
| total seconds | 9.21 | 8.65 | -0.56 (-2.53 to 1.21) | 0.621 | no difference shown |
| tool seconds | 2.94 | 2.36 | -0.57 (-2.27 to 0.65) | 0.703 | no difference shown |

**live** (7 tasks, 21 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.86 | 0.86 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.76 | 3.19 | +0.43 (-0.10 to 0.90) | 0.250 | no difference shown |
| failed steps | 0.67 | 0.90 | +0.24 (-0.14 to 0.67) | 0.500 | no difference shown |
| input tokens | 24,222 | 27,928 | +3,706 (-477.38 to 8,016) | 0.234 | no difference shown |
| output tokens | 643.05 | 653.43 | +10.38 (-116.95 to 123.38) | 0.828 | no difference shown |
| total seconds | 10.34 | 10.37 | +0.03 (-1.88 to 2.06) | 0.953 | no difference shown |
| tool seconds | 5.57 | 5.38 | -0.19 (-1.43 to 1.18) | 0.750 | no difference shown |

**held-out tasks** (6 tasks, 18 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.83 | 0.83 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 2.94 | 3.06 | +0.11 (-0.22 to 0.44) | 1.000 | no difference shown |
| failed steps | 0.50 | 0.44 | -0.06 (-0.22 to 0.11) | 1.000 | no difference shown |
| input tokens | 24,948 | 25,532 | +584.00 (-1,902 to 2,847) | 0.813 | no difference shown |
| output tokens | 797.94 | 790.61 | -7.33 (-153.22 to 145.56) | 0.875 | no difference shown |
| total seconds | 9.62 | 8.86 | -0.76 (-2.44 to 0.85) | 0.469 | no difference shown |
| tool seconds | 4.35 | 3.61 | -0.74 (-1.79 to 0.16) | 0.250 | no difference shown |

**pages where a first try tends to miss** (4 tasks, 12 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.75 | 0.75 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.25 | 3.83 | +0.58 (-0.25 to 1.17) | 0.375 | no difference shown |
| failed steps | 1.08 | 1.58 | +0.50 (-0.08 to 1.08) | 0.375 | no difference shown |
| input tokens | 29,116 | 34,669 | +5,553 (-847.75 to 11,571) | 0.375 | no difference shown |
| output tokens | 849.33 | 825.25 | -24.08 (-222.00 to 173.83) | 1.000 | no difference shown |
| total seconds | 11.58 | 11.59 | +0.01 (-3.20 to 3.23) | 1.000 | no difference shown |
| tool seconds | 5.72 | 5.54 | -0.18 (-2.05 to 1.98) | 1.000 | no difference shown |

**something lies ahead** (12 tasks, 36 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 0.92 | 0.92 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.86 | 4.00 | +0.14 (-0.28 to 0.56) | 0.625 | no difference shown |
| failed steps | 0.42 | 0.50 | +0.08 (-0.17 to 0.39) | 0.750 | no difference shown |
| input tokens | 31,848 | 33,847 | +1,999 (-1,973 to 6,048) | 0.354 | no difference shown |
| output tokens | 799.94 | 842.58 | +42.64 (-59.86 to 140.25) | 0.446 | no difference shown |
| total seconds | 9.59 | 9.40 | -0.19 (-1.81 to 1.22) | 0.833 | no difference shown |
| tool seconds | 3.84 | 3.39 | -0.45 (-1.82 to 0.55) | 0.639 | no difference shown |

**nothing lies ahead** (4 tasks, 12 pairs)

| | empty | stale | difference (95% interval) | p | |
|:--|--:|--:|:--|--:|:--|
| pass | 1.00 | 1.00 | 0.00 (0.00 to 0.00) | 1.000 | no difference shown |
| calls | 3.42 | 3.33 | -0.08 (-1.58 to 1.00) | 1.000 | no difference shown |
| failed steps | 0.75 | 0.75 | +0.00 (-0.50 to 0.50) | 1.000 | no difference shown |
| input tokens | 28,278 | 28,223 | -54.83 (-10,726 to 8,984) | 1.000 | no difference shown |
| output tokens | 660.58 | 613.25 | -47.33 (-215.33 to 118.17) | 0.750 | no difference shown |
| total seconds | 10.05 | 9.41 | -0.64 (-2.88 to 2.76) | 0.875 | no difference shown |
| tool seconds | 4.82 | 4.55 | -0.26 (-1.49 to 1.98) | 1.000 | no difference shown |

empty: 75 runs, 72 passed, a memory shown in 0

repair: 75 runs, 72 passed, a memory shown in 12

ahead: 75 runs, 72 passed, a memory shown in 30

stale: 48 runs, 45 passed, a memory shown in 39

load when a run started: 7 to 10, median 8
