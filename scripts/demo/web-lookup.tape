Output "assets/images/pi-web-lookup-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 760

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "Find the paper that introduced LoRA and sum up its main result in one sentence, with a link."
Sleep 500ms
Enter
Wait+Screen@180s /\d+s · \d+:\d+ [AP]M/
Sleep 6s
