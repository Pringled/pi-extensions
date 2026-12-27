Output "assets/images/pi-artifacts-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 760

Hide
Type "cd $DEMO_HOME/sweep && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Type "Write plot.py, which saves the results of sweep.py to results.csv and then plots the loss per learning rate in loss.png. Run it, then write report.md with the 3 best runs. Answer in one short sentence."
Sleep 500ms
Enter
Wait+Screen@180s /\d+s · \d+:\d+ [AP]M/
Sleep 2500ms

Type "/artifacts"
Sleep 500ms
Enter
Sleep 2500ms
Space
Sleep 3500ms
Escape
Sleep 700ms
Down
Sleep 500ms
Down
Sleep 700ms
Space
Sleep 6s
