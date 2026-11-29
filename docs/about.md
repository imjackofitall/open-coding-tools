---
title: About me, and why this exists
nav: About me, and why
section: home
order: 0.5
summary: We are all DevOps now. How a career from helpdesk to managing engineering teams led me here, and why I build trust into the kitchen rather than hoping for it.
---

We are all DevOps now. I was mid-way through a career change from IT/technical support to software engineering. Moving from roughly a decade working as a level 1 helpdesk engineer, through all the ranks associated with that, to managing a secure facility with 700+ cameras, and systems for security, locks, gates and PLCs feeding into one system.

I realised this was not where I wanted to be. My mum has been a software engineer her whole life. We always had an awesome internet-connected setup from home, my mum working remotely before anyone even thought that was possible. I was programming in C before kids in my class had mastered Microsoft Word. This is not a flex, it's just part of my journey. My last few roles as a software engineer were managing teams that grew from 6 to 17, then splitting those teams and managing 4 teams.

My whole career has been IC, management, project management and lots of things in between. Back to the DevOps part. I was interviewed by Pedro, a DevOps engineer who had a similar IT support background. Over time we developed a friendship, and he and his team, Dan, Soorian, Alex and Marcos, were always around and always open to sharing their day-to-day work in DevOps.

I worked in a nearby feature team, shipping them bugs to fix with our deployments, and taking learning and knowledge back for the benefit of my team. As a developer, I became excited about their work.

## Boiling it down, for me DevOps was, at its core, 2 things

1. How do you make the cost of a mistake by any developer as low as possible?
2. How do you make the right thing to do the easiest thing to do?
   1. When something goes wrong, how do you guide or prompt the developer to be able to fix their own mistake?

## Why call it a harness, and how do we build trust?

I've been watching Lauren Tan (I suggest you watch all her published videos, you might see them as the goldmine I have). She talks about increasing the trust in your "harness", but also that the word harness doesn't quite fit what we are doing here. I myself (Lauren mentions this also) have almost negative trust right now with the generic coding harnesses out there.

The word harness implies to me you are putting a saddle on one racehorse, but you yourself are the driver. Trying to put one saddle and harness on all of the racehorses sounds like a recipe for disaster. I haven't ridden a horse, but trying to control multiple different non-deterministic, ultra-competitive horses at once... well... sounds tough.

The misalignment is huge. The agents OFTEN make mistakes, choose the easy path (at the cost of performance, requirements or security) or just straight up delete tests to get a metric green. I found myself reminiscing about a time when I was managing a lot of people, trying my best to support them, losing my mind trying to keep all the plates spinning just to keep the executives above me informed, the team below me unblocked and feeling safe and secure, and that they could do the best job they could.

## Who is at fault?

There is an issue with this analogy though. To me, one of my core principles is positive intent. I very much believe that humans working together are acting in the best way (to them), and any "failure" is not on purpose but an issue with a way of working, process or guardrail. Let me crystallise it for you. We have all made similar mistakes, but:

> Is it the fault of a junior engineer if they take down the site or database, or introduce a bug to your system?

<aside class="callout idea" aria-label="Quick tangent">

**Quick tangent.** I personally don't like a no-blame culture, I like to implement a Just Culture.

A just culture is a workplace safety and accountability approach that balances learning from mistakes with holding people responsible for unsafe choices. Rather than simply blaming individuals when errors happen, it examines how system design, workflows, and choices contribute to an outcome.

</aside>

So, is the junior to blame for their mistake? The only correct answer is of course not. Why did they have access to do that? Why was their code not checked multiple times? Why was their change taken through the system, through multiple checks and the hands of multiple people, to arrive at an issue?

The first thing you do is work with that person and say, yes, the outcome looks bad. But you yourself shouldn't take this to heart (they will, but this is where manager support comes in). The team does an RCA, finds what needs to change, and ensures that this case doesn't happen again. Guidance will not stop it happening again.

Writing this in your release plan is not going to help:

> Ensure you run `npm run ci:drift-detection` before the next step.

This is a simple example on purpose. We know: if you HAVE to do something, then make it mandatory. If a person ran with `--force`, why did they have access to do that? What guidance or broken process told them that's what they had to do?

## Wrapping it up

So yeah, this is the bread and butter of the DevOps engineer, in their words, not mine.

> Developers are stupid, we have to protect them from themselves.

The only issue is that when a junior engineer says they made an honest mistake, I always believe it. With AI agents... I don't.
