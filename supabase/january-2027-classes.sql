-- January 2027 group classes, from the schedule on the website.
-- Run once, after app-schema.sql. Classes that have already passed are skipped.
insert into public.class_sessions (type_id, starts_at, capacity)
select w.type_id, (d::date + w.at) at time zone 'America/Chicago', t.capacity
from generate_series(date '2027-01-02', date '2027-01-30', interval '1 day') d
join (values
  (1,'silver',time '09:00'), (1,'mbb',time '11:00'), (1,'fab',time '17:00'),
  (2,'fab',time '11:00'),    (2,'mbb',time '18:00'),
  (3,'silver',time '09:00'), (3,'mbb',time '11:00'),
  (4,'fab',time '11:00'),    (4,'mbb',time '18:00'),
  (5,'silver',time '09:00'), (5,'mbb',time '11:00'),
  (6,'mbb',time '09:00'),    (6,'fab',time '11:00')
) as w(dow, type_id, at) on w.dow = extract(isodow from d)
join public.class_types t on t.id = w.type_id
where (d::date + w.at) at time zone 'America/Chicago' > now()
on conflict (type_id, starts_at) do nothing;
