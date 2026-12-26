Output "assets/images/pi-memo-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 980

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
# Show the commands Pi runs, not one folded row, so python3 vs uv run is visible
Ctrl+O
Show

Sleep 1s
Type@20ms "Run test_stats.py with unittest, don't fix anything."
Sleep 500ms
Enter
Wait+Screen@120s /fail/
Sleep 3s
Type@20ms "Use uv run for Python in this repo, never bare python."
Sleep 500ms
Enter
Wait+Screen@120s /Remembered:.*uv/
Sleep 3s
Type "/new"
Sleep 500ms
Enter
Sleep 2s
Type@20ms "Run test_stats.py with unittest, don't fix anything."
Sleep 500ms
Enter
Wait+Screen@120s /uv run python/
Wait+Screen@120s /\d+s · \d+:\d+ [AP]M/
Sleep 5s
