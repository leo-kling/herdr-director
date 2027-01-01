# Local model: a model that runs on your computer

An agent normally uses a model on somebody else's computers, with a plan or a key. A local model runs on yours. It needs neither, but it is slower and does less.

**This is experimental.** It suits small tasks that have a test: a fix, a test, a small feature in a few files. It is not for large changes or long tasks, and it cannot lead.

## What your computer needs

- A Mac with an Apple chip, or Linux. We have only tried it on a Mac.
- 16 GB of memory. With 8 GB, Director does not recommend it, because almost nothing would be left for your other apps.
- Free disk space: the size of the model, plus 10 GB that Director leaves free. The model proposed for 16 GB is a download of about 6 GB.

If Director says **Python runs under Rosetta**, your Mac has an Apple chip. Make the arm64 version of `python3` the first one on your PATH, then reopen Herdr.
Run `python3 -c 'import platform; print(platform.machine())'` in a new terminal to check. It should print `arm64`.

## Set it up

1. Go to **Settings → Agents**, press **Add agent**, then choose **Local model**, above the list. Or tell your lead "I want a model on my computer", and press **See it** in the notice it shows.
2. Read the page. Director proposes one model for your computer and says how big it is, how much memory it uses and what will be installed.
3. Press **Download and set up**. You can close Settings: the download goes on. **Pause** keeps what is downloaded. **Cancel** deletes the new download and brings back your previous choice, even during the small task.
4. Director then gives the model a small task, for 5 minutes at most. The page says **Works on this computer**, or why it did not work.
5. If you closed Settings, come back to this page for the last step. Director adds the agent that uses the model. When it says **Ready**, press **Use in this project**.

![The page of the local model: the model proposed, what it is good at, its size, and the button Download and set up](screenshots/local-model.png)

Then ask your lead for it by name: "Give this ticket to the local model." It is never chosen by itself and cannot be the default agent. It does one ticket at a time.

**The model runs on your computer. The agent that uses it runs with your rights, and it can still reach the network.** Read [Safety](safety.md).

## How slow it is

We measured one Mac, an M2 with 16 GB of memory, while other work was running. The model read about 150 tokens a second and wrote 10 to 12. A token is a piece of a word. The agent reads about 5,000 of them before it starts, so its first sign takes 40 seconds to a minute.

Your computer will differ. After the small task, the agent's page shows your own numbers.

**Not tested by us** means we have no result for this exact model file and version of llama.cpp. The small task then tells you more than we can.

## Where the model runs

While the model runs, open **Settings → Agents → Local model** or run `director-local status`. **Runs on** says where llama.cpp put the model’s layers. It chooses again each time the model wakes.

- **On the graphics card** means all the layers fit there. The processor can still do some work.
- **Partly on the graphics card** shows how many layers went there. If there was too little free memory, Director suggests a smaller model when one looks likely to fit.
- **On the processor** means no layer went to the card.
- **Unknown** means the server did not give enough information.

The number beside Metal or Vulkan is how much memory was free **when the model loaded**. On a Mac the graphics card shares memory with your apps. Director shows these details only for a server it starts itself.

![The Local model page in the demo, with layer count, free memory at load time and speed on the small task](screenshots/local-model-running.png)

## What we tried

On Dec 26, 2026, on that Mac, we set up MiMo-V2.6 9B as this page says, then gave it five tickets in a very small Python project. We read the code each time.

| Ticket | What came out | Time |
| --- | --- | --- |
| Fix a rounding bug | Right, with a test | 4 min 37 s |
| Add the missing tests of a function | Right | 2 min 58 s |
| Add a small function | Right, with tests | 3 min 52 s |
| Rename a function in two files and its test | Right | 3 min 28 s |
| Add a whole command line tool, too large on purpose | Not done. It copied the work of another ticket, then Director stopped it because it went in circles | 4 min 10 s |

It committed and wrote its report on the first four. It used up to 7.2 GB of memory.

**What this does not say.** Five tickets are few, and each one was done once. The project was tiny and each ticket said exactly what to do. Your code is larger, so expect more failures. Before these five, with other settings, it got the small function wrong and asked a question,
then finished it after the answer. So read the code, not only the report.

We also ended the model by force during two other tries. Both times the dev finished its ticket after a message. It sometimes asks about something that the ticket already says: answer in its tab, or let your lead answer.

The agent cannot run `git push`: that is for your lead. It does not read your own `CLAUDE.md` or your skills. It reads the `AGENTS.md` of the project.

## Use it day to day

Director starts one Local model dev at a time. Pausing a ticket, canceling it or stopping its dev leaves the server available for the next dev.

Open **Local model** in **Settings → Agents**:

- **Running** shows the memory it uses. After 5 minutes without work it gives most of it back, and it wakes by itself. It then reads the conversation again: in our try, the next answer took a little more than a minute. Director stops the server after 15 minutes without a user. **Stop now** gives back everything.
- **Change model** shows the others. The one you have keeps working until the new one is downloaded. If Director says a dev is using the model, wait for the dev to finish before you resume or cancel.
- **Remove** deletes the model and the program that ran it, and says how much disk comes back. If a dev is using it, stop the dev first.

## Use a model you already have

On the same page, open **I already have a model**:

- **Ollama, LM Studio or the Llama app:** start it first, then choose a model that runs on this computer. Director leaves out Ollama models with names ending in `-cloud` or `:cloud`. Director never starts, stops or changes your app. It keeps any model it downloaded before. **Remove** frees that space and forgets your server.
- **A `.gguf` file:** Director uses it where it is. It never copies, changes or deletes it.

## If something goes wrong

| The page says | What to do |
| --- | --- |
| **There is not enough space on this disk** | Choose a smaller model, or free some space and press **Check again** |
| **The download stopped at …** | Press **Resume**. What you have is kept |
| **The file is not the one we expected** | Director deleted it. Press **Download again** |
| **Your other apps use most of the memory** | Close some apps, or go on and expect it to be very slow |
| **It did not pass the small task** | Close some apps and press **Try again**, or choose another model |
| **Ollama gives this model 4,096 tokens** | In Ollama's settings, raise the context length to 32,768 or more, then choose the model again |
| **The local model stopped** | Read the reason under it, then press **Start again** |
| **The local model stopped answering** (in the dev's tab) | Send the dev a message, such as "Go on". The model starts again and the conversation is kept |

Next: [Workflows](workflows.md), for work that starts by itself.
