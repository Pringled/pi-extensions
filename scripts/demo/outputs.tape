Output "assets/images/pi-outputs-dark.gif"

Source "scripts/demo/style-dark.tape"
# Wide enough for the number of artifacts in the context bar
Set Width 1620
Set Height 900

Hide
Type "cd $DEMO_HOME/sweep && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Type@15ms "Write plot.py, which saves the results of sweep.py to results.csv and then plots the loss per learning rate in loss.png. Run it, then write report.md with the 3 best runs. Answer in one short sentence."
Sleep 500ms
Enter
Wait+Screen@180s /Artifacts  /
Sleep 2500ms

Type "/artifacts"
Sleep 500ms
Enter
Sleep 2500ms
Enter
Sleep 3500ms
Escape
Sleep 700ms
# The table is made first, so it is the last one, also when Pi makes more files
Down@400ms 5
Sleep 300ms
Enter
Sleep 2s
Down@150ms 12
Sleep 4s
