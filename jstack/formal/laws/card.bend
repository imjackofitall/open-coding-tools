import Base

# The card lanes, as jstack/dashboard/core/cards/rules.ts moves them (canMove, and apply's "move").
# A card here is its lane, whether the acting agent holds it, and its acceptance items, each True
# when a human verified it pass. One agent acts, so "holds" is `card.agent === who.name`. Titles,
# claims, suggestions and the log are outside the model: no move reads them.
#
# Requirement: LANE-1 An agent's move lands a card only in doing or review
# An agent SHALL move a card only to doing (taking a ready card) or to review. A move to idea,
# shaping, ready or done by an agent MUST be refused.
# Scenario: WHEN an agent moves a card to ready or done THEN the move is refused and the card stays.
# Relied on: LANE-1 lets only a human move a card to ready or done
# Proved: formal/laws/card.bend!agent_lands_in_doing_or_review
#
# Requirement: LANE-2 A card moves to done only with every item verified pass
# A move to done SHALL need at least one acceptance item, and every item verified pass by a human.
# Scenario: WHEN a human moves a card to done with an item not verified pass THEN the move is refused.
# Relied on: LANE-2 moves a card to done only when every item is verified pass
# Proved: formal/laws/card.bend!done_needs_every_item_pass
#
# Requirement: LANE-3 No run of agent moves puts a card in ready or done
# Whatever moves agents try, in any order and any number, a card that was not in ready or done
# MUST NOT end up in either. Only a human puts it there.
# Scenario: WHEN agents try any list of moves on a card in shaping THEN it never reaches ready or done.
# Relied on: LANE-3 lets an agent take only a ready card, and work only its own
# Proved: formal/laws/card.bend!agents_never_reach_ready_or_done

type Lane is Data:
  InIdea{}
  InShaping{}
  InReady{}
  InDoing{}
  InReview{}
  InDone{}

type Who is Data:
  Human{}
  Agent{}

type Card is Data:
  Card{lane: Lane, held: Bool, items: +List<Bool>}

def rank(l: Lane) -> Nat:
  match l:
    case InIdea{}:
      0n
    case InShaping{}:
      1n
    case InReady{}:
      2n
    case InDoing{}:
      3n
    case InReview{}:
      4n
    case InDone{}:
      5n

def is_ready(l: Lane) -> Bool:
  match l:
    case InReady{}:
      True{}
    case _:
      False{}

def is_doing(l: Lane) -> Bool:
  match l:
    case InDoing{}:
      True{}
    case _:
      False{}

# The lanes only a human puts a card in.
def human_set(l: Lane) -> Bool:
  match l:
    case InReady{}:
      True{}
    case InDone{}:
      True{}
    case _:
      False{}

# The lanes an agent may move a card to.
def agent_lane(l: Lane) -> Bool:
  match l:
    case InDoing{}:
      True{}
    case InReview{}:
      True{}
    case _:
      False{}

def every(items: +List<Bool>) -> Bool:
  match items:
    case Nil{}:
      True{}
    case Con{h, t}:
      Bool.and(h, every(t))

# At least one item, and every one verified pass.
def passed(items: +List<Bool>) -> Bool:
  match items:
    case Nil{}:
      False{}
    case Con{h, t}:
      Bool.and(h, every(t))

def some(items: +List<Bool>) -> Bool:
  match items:
    case Nil{}:
      False{}
    case Con{h, t}:
      True{}

# What a human's move to `to` needs of the items.
def human_may(to: Lane, +items: +List<Bool>) -> Bool:
  match to:
    case InReady{}:
      some(items)
    case InDone{}:
      passed(items)
    case _:
      True{}

# canMove: whether `who` may move the card to `to`.
def can_move(c: Card, who: Who, +to: Lane) -> Bool:
  match c:
    case Card{+lane, held, +items}:
      match who:
        case Agent{}:
          match to:
            case InDoing{}:
              is_ready(lane)
            case InReview{}:
              Bool.and(is_doing(lane), held)
            case _:
              False{}
        case Human{}:
          Bool.and(Bool.not(Nat.is_eq(rank(lane), rank(to))), human_may(to, items))

# The card after an agent's move to `to`: taking a card makes it the agent's; a refused move
# changes nothing.
def moved(ok: Bool, c: Card, +to: Lane) -> Card:
  match ok:
    case True{}:
      match c:
        case Card{lane, held, items}:
          Card{to, Bool.or(is_doing(to), held), items}
    case False{}:
      c

def step(+c: Card, +to: Lane) -> Card:
  moved(can_move(c, Agent{}, to), c, to)

# Agents try each move in turn.
def run(tries: +List<Lane>, c: Card) -> Card:
  match tries:
    case Nil{}:
      c
    case Con{to, t}:
      run(t, step(c, to))

def lane_of(c: Card) -> Lane:
  match c:
    case Card{lane, held, items}:
      lane

def items_of(c: Card) -> +List<Bool>:
  match c:
    case Card{lane, held, items}:
      items

def disc(b: Bool) -> Type:
  match b:
    case False{}:
      Unit
    case True{}:
      Empty

def bool_clash(e: {False{} == True{} : Bool}) -> Empty:
  %e : disc(_)
  Unit{}

# LANE-1: a move an agent may make lands in doing or review.
law agent_lands_in_doing_or_review:
  for +c: Card
  for +to: Lane
  for ok: {can_move(c, Agent{}, to) == True{} : Bool}
  {agent_lane(to) == True{} : Bool}

def agent_lands_in_doing_or_review(c, to, ok):
  match c:
    case Card{lane, held, items}:
      match to:
        case InIdea{}:
          Empty.absurd({False{} == True{} : Bool}, bool_clash(ok))
        case InShaping{}:
          Empty.absurd({False{} == True{} : Bool}, bool_clash(ok))
        case InReady{}:
          Empty.absurd({False{} == True{} : Bool}, bool_clash(ok))
        case InDoing{}:
          {==}
        case InReview{}:
          {==}
        case InDone{}:
          Empty.absurd({False{} == True{} : Bool}, bool_clash(ok))

law and_right:
  for a: Bool
  for +b: Bool
  for e: {Bool.and(a, b) == True{} : Bool}
  {b == True{} : Bool}

def and_right(a, b, e):
  match a:
    case True{}:
      e
    case False{}:
      Empty.absurd({b == True{} : Bool}, bool_clash(e))

# LANE-2: whoever moves a card to done, every item is verified pass.
law done_needs_every_item_pass:
  for +c: Card
  for who: Who
  for ok: {can_move(c, who, InDone{}) == True{} : Bool}
  {passed(items_of(c)) == True{} : Bool}

def done_needs_every_item_pass(c, who, ok):
  match c:
    case Card{lane, held, items}:
      match who:
        case Agent{}:
          Empty.absurd({passed(items) == True{} : Bool}, bool_clash(ok))
        case Human{}:
          and_right(Bool.not(Nat.is_eq(rank(lane), 5n)), passed(items), ok)

# One agent move keeps a card out of ready and done.
law step_stays_out:
  for +c: Card
  for +to: Lane
  for e: {human_set(lane_of(c)) == False{} : Bool}
  {human_set(lane_of(step(c, to))) == False{} : Bool}

def step_stays_out(c, to, e):
  match c:
    case Card{lane, held, items}:
      # A refused move leaves the card as it was, so `e` is the goal; the two allowed moves land
      # in doing or review.
      match lane held to:
        case _ _ InIdea{}:
          e
        case _ _ InShaping{}:
          e
        case _ _ InReady{}:
          e
        case _ _ InDone{}:
          e
        case InReady{} _ InDoing{}:
          {==}
        case InIdea{} _ InDoing{}:
          e
        case InShaping{} _ InDoing{}:
          e
        case InDoing{} _ InDoing{}:
          e
        case InReview{} _ InDoing{}:
          e
        case InDone{} _ InDoing{}:
          e
        case InDoing{} True{} InReview{}:
          {==}
        case InDoing{} False{} InReview{}:
          e
        case InIdea{} _ InReview{}:
          e
        case InShaping{} _ InReview{}:
          e
        case InReady{} _ InReview{}:
          e
        case InReview{} _ InReview{}:
          e
        case InDone{} _ InReview{}:
          e

# LANE-3: from any card not in ready or done, no list of agent moves reaches either.
law agents_never_reach_ready_or_done:
  for +tries: +List<Lane>
  for +c: Card
  for e: {human_set(lane_of(c)) == False{} : Bool}
  {human_set(lane_of(run(tries, c))) == False{} : Bool}

def agents_never_reach_ready_or_done(tries, c, e):
  match tries:
    case Nil{}:
      e
    case Con{to, t}:
      agents_never_reach_ready_or_done(t, step(c, to), step_stays_out(c, to, e))
