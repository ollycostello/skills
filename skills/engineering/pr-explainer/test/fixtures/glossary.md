# Remindly

The shared language of a made-up reminders app, used only by these tests.

**Reminder**:
Something the user asked to be told about at a time they chose, in their own
time zone.
_Avoid_: alarm, alert.

**Home zone**:
The time zone the user's phone was last in. A reminder's time is read in it.

**Scheduler**:
The worker that wakes each minute and hands due reminders to the push service.

**Delivery**:
One attempt to put a reminder on the user's phone.
_Avoid_: notification.
