# Local model: a model that runs on your computer

An agent normally uses a model on somebody else's computers, with a plan or a key. A local model runs on yours. It needs neither, but it is slower and does less.

**This is experimental.** It suits small tasks that have a test: a fix, a test, a small feature in a few files. It is not for large changes or long tasks, and it cannot lead.

## What your computer needs

- A Mac with an Apple chip, or Linux. We have only tried it on a Mac.
- 16 GB of memory. With 8 GB, Director does not recommend it, because almost nothing would be left for your other apps.
- Free disk space: the size of the model, plus 10 GB that Director leaves free. The model proposed for 16 GB is a download of about 6 GB.

## Set it up

1. Go to **Settings → Agents**, press **Add agent**, then choose **Local model**, above the list. Or tell your lead "I want a model on my computer", and press **See it** in the notice it shows.
2. Read the page. Director proposes one model for your computer and says how big it is, how much memory it uses and what will be installed.
3. Press **Download and set up**. You can close Settings: the download goes on. **Pause** keeps what is downloaded. **Cancel** deletes it.
4. Director then gives the model a small task, for 5 minutes at most. The page says **Works on this computer**, or why it did not work.
5. If you closed Settings, come back to this page for the last step. Director adds the agent that uses the model. When it says **Ready**, press **Use in this project**.

![The page of the local model: the model proposed, what it is good at, its size, and the button Download and set up](screenshots/local-model.png)

Then ask your lead for it by name: "Give this ticket to the local model." It is never chosen by itself and cannot be the default agent. It does one ticket at a time.

**The model runs on your computer. The agent that uses it runs with your rights, and it can still reach the network.** Read [Safety](safety.md).

## How slow it is

We measured one Mac, an M2 with 16 GB of memory, while other work was running. The model read about 150 tokens a second and wrote 10 to 12. A token is a piece of a word. An agent often reads 10,000 of them before it starts, so its first sign takes more than a minute.

Your computer will differ. After the small task, the agent's page shows your own numbers.

**Not tested by us** means that we have not put this model through our own series of tasks. The small task then tells you more than we can.

## Use it day to day

Open **Local model** in **Settings → Agents**:

- **Running** shows the memory it uses. After 5 minutes without work it gives most of it back, and it wakes by itself. **Stop now** gives back everything.
- **Change model** shows the others. The one you have keeps working until the new one is downloaded.
- **Remove** deletes the model and the program that ran it, and says how much disk comes back. If a dev is using it, stop the dev first.

## Use a model you already have

On the same page, open **I already have a model**:

- **Ollama, LM Studio or the Llama app:** start it first, then choose the model. Director never starts, stops or changes your app.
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
