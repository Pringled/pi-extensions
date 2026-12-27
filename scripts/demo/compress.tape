# The README's GIFs play the part before /compact at 2x, done after recording with C as the second /compact is typed at:
# ffmpeg -i in.gif -filter_complex "setpts='if(lt(T,C),PTS/2,PTS-C/2/TB)',fps=25,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none" out.gif
Output "assets/images/pi-compress-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 860

Hide
Type "cd $DEMO_HOME/sweep && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "I'm about to run a hyperparameter sweep. Don't look at the code, just wait for the results."
Sleep 500ms
Enter
Wait+Screen@120s /(?s)the results\..*\d+s · \d+:\d+ [AP]M/
Sleep 1s
# With !, the whole output is in the context, where Pi itself might only look at the end of it
Type@20ms "!python3 sweep.py"
Sleep 500ms
Enter
Wait+Screen@120s /run 240/
Sleep 2s
Type@20ms "Which run is the best?"
Sleep 500ms
Enter
Wait+Screen@120s /(?s)the best\?.*\d+s · \d+:\d+ [AP]M/
Sleep 2s
Type@20ms "Which matters more, the learning rate or the batch size?"
Sleep 500ms
Enter
Wait+Screen@120s /(?s)batch size\?.*\d+s · \d+:\d+ [AP]M/
Sleep 3s
Type "/compact"
Sleep 500ms
Enter
Wait+Screen@120s /[Cc]ompacted/
Sleep 3s
Type@20ms "What was the loss of run 137?"
Sleep 500ms
Enter
Wait+Screen@120s /(?s)run 137\?.*\d+s · \d+:\d+ [AP]M/
Sleep 6s
