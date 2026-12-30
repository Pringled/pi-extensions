# The README's GIFs play the part between the prompt and Pi's reply at 2.5x, done after recording with C as the second the reply is done:
# ffmpeg -i in.gif -filter_complex "setpts='if(lt(T,3),PTS,if(lt(T,C),3/TB+(PTS-3/TB)/2.5,PTS-(C-3)*0.6/TB))',fps=25,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none" out.gif
Output "assets/images/pi-background-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 860

# click.py lets the tape click: ctrl+g, some text and ctrl+g again clicks that text on screen
Hide
Type "cd $DEMO_HOME/stats && clear && exec $CLICK $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 5s
Show

Sleep 500ms
Type@20ms "Run train.py and embed.py in the background, and tell me the final loss when both are done."
Sleep 500ms
Enter
# Both jobs share one line, which a click unfolds
Wait+Screen@60s /▸ 2 jobs/
Wait+Screen@60s /●[^…❯]*\n\s*▸ 2 jobs/
Sleep 2s
Ctrl+G
Type@1ms "▸ 2 jobs"
Ctrl+G
Sleep 3s
# A click on a job opens its live output, and ← goes to the list of all jobs
Ctrl+G
Type@1ms "bg1 "
Ctrl+G
Sleep 5s
Left
Sleep 2500ms
Up
Sleep 1s
Enter
Sleep 4s
Escape
Wait+Screen@120s /jobs exited 0/
Wait+Screen@120s /●[^…❯]*\n\s*─{40}/
Sleep 5s
