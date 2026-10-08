package jsonrpc

import (
	"encoding/json"
	"reflect"
)

// 发给客户端的 JSON 里，数组字段一律是数组：TS 内核从不发 null 的数组，客户端对它们直接 .map/.some/.at。
// Go 的 nil 切片会编码成 null（append 到 nil 上、var 声明、过滤后为空都会得到 nil），逐处小心靠不住，
// 所以在出口统一把 nil 切片换成空切片。[]byte（含 json.RawMessage）不动：空的 RawMessage 不是合法 JSON；
// 自己实现了 json.Marshaler 的类型也不动。不改调用方的值：要换的地方拷一份再换，共享的结构不会被并发改写。
// 只走导出字段：匿名嵌入的非导出结构体里由 encoding/json 提升出来的字段这里看不到（反射设不了），
// 发给客户端的类型目前没有这种写法，新增类型时别用。

var marshalerType = reflect.TypeOf((*json.Marshaler)(nil)).Elem()

// fillNilSlices 返回一个 nil 切片都换成了空切片的值；没有 nil 切片时原样返回。
func fillNilSlices(value any) any {
	if value == nil {
		return nil
	}
	fixed, changed := fill(reflect.ValueOf(value))
	if !changed {
		return value
	}
	return fixed.Interface()
}

func custom(t reflect.Type) bool {
	return t.Implements(marshalerType) || reflect.PointerTo(t).Implements(marshalerType)
}

func fill(v reflect.Value) (reflect.Value, bool) {
	switch v.Kind() {
	case reflect.Interface:
		if v.IsNil() {
			return v, false
		}
		return fill(v.Elem())
	case reflect.Pointer:
		if v.IsNil() || custom(v.Type().Elem()) {
			return v, false
		}
		fixed, changed := fill(v.Elem())
		if !changed {
			return v, false
		}
		copied := reflect.New(v.Type().Elem())
		copied.Elem().Set(fixed)
		return copied, true
	case reflect.Slice:
		if v.Type().Elem().Kind() == reflect.Uint8 || custom(v.Type()) {
			return v, false
		}
		if v.IsNil() {
			return reflect.MakeSlice(v.Type(), 0, 0), true
		}
		var copied reflect.Value
		for i := 0; i < v.Len(); i++ {
			fixed, changed := fill(v.Index(i))
			if !changed {
				continue
			}
			if !copied.IsValid() {
				copied = reflect.MakeSlice(v.Type(), v.Len(), v.Len())
				reflect.Copy(copied, v)
			}
			copied.Index(i).Set(fixed)
		}
		if copied.IsValid() {
			return copied, true
		}
		return v, false
	case reflect.Array:
		if v.Type().Elem().Kind() == reflect.Uint8 || custom(v.Type()) {
			return v, false
		}
		var copied reflect.Value
		for i := 0; i < v.Len(); i++ {
			fixed, changed := fill(v.Index(i))
			if !changed {
				continue
			}
			if !copied.IsValid() {
				copied = reflect.New(v.Type()).Elem()
				copied.Set(v)
			}
			copied.Index(i).Set(fixed)
		}
		if copied.IsValid() {
			return copied, true
		}
		return v, false
	case reflect.Map:
		if v.IsNil() || custom(v.Type()) {
			return v, false
		}
		var copied reflect.Value
		iter := v.MapRange()
		for iter.Next() {
			fixed, changed := fill(iter.Value())
			if !changed {
				continue
			}
			if !copied.IsValid() {
				copied = reflect.MakeMapWithSize(v.Type(), v.Len())
				inner := v.MapRange()
				for inner.Next() {
					copied.SetMapIndex(inner.Key(), inner.Value())
				}
			}
			copied.SetMapIndex(iter.Key(), fixed)
		}
		if copied.IsValid() {
			return copied, true
		}
		return v, false
	case reflect.Struct:
		if custom(v.Type()) {
			return v, false
		}
		var copied reflect.Value
		for i := 0; i < v.NumField(); i++ {
			if !v.Type().Field(i).IsExported() {
				continue
			}
			fixed, changed := fill(v.Field(i))
			if !changed {
				continue
			}
			if !copied.IsValid() {
				copied = reflect.New(v.Type()).Elem()
				copied.Set(v)
			}
			copied.Field(i).Set(fixed)
		}
		if copied.IsValid() {
			return copied, true
		}
		return v, false
	}
	return v, false
}
